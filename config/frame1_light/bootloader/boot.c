/* Frame1 Light boot stub: a permanent first stage at 0x08000000 that is never rewritten by
 * firmware updates. It decides between the HayBox app at 0x08020000 and the STM32 ROM DFU
 * bootloader:
 *
 *   - the app asked for DFU (reboot_to_dfu() flag in CCM RAM)  -> ROM DFU
 *   - Start held while plugging in                             -> ROM DFU
 *   - no valid app (erased, or an update was interrupted)      -> ROM DFU
 *   - otherwise                                                -> app
 *
 * So a failed or interrupted update always ends up back in DFU, ready to retry, and never needs
 * the BOOT0 pin. It takes the place of the factory Frame1 bootloader (same app address), so the
 * same app image runs behind either.
 *
 * It runs on the reset-default 8 MHz HSI clock, uses no RAM besides the stack, no interrupts,
 * and no libc, and leaves the clocks and peripherals as it found them for the app. */

#include <stdint.h>
#include <stm32f3xx.h>

#define APP_BASE          0x08020000u
#define APP_END           0x08078000u /* config storage starts here */
#define SYSTEM_MEMORY     0x1FFFD800u /* STM32F303xD/E ROM bootloader, AN2606 */
#define DFU_FLAG_ADDR     0x10000000u /* start of CCM RAM, see g_dfu_request in HAL/stm32f3 */
#define DFU_MAGIC         0xDF00B007u

#define BOOT_VERSION      1u

extern uint32_t _estack;
void Reset_Handler(void);
static void Fault_Handler(void);

__attribute__((section(".isr_vector"), used)) const uint32_t g_boot_vectors[16] = {
    [0] = (uint32_t)&_estack,
    [1] = (uint32_t)Reset_Handler,
    [2] = (uint32_t)Fault_Handler, // NMI
    [3] = (uint32_t)Fault_Handler, // HardFault
    [4] = (uint32_t)Fault_Handler, // MemManage
    [5] = (uint32_t)Fault_Handler, // BusFault
    [6] = (uint32_t)Fault_Handler, // UsageFault
};

/* Identifies this stub to the web updater (configurator/js/firmware.js), which reads it back
 * over DFU to tell it apart from the factory Frame1 bootloader or an old standalone HayBox
 * image. Fixed at 0x08000040, right after the vector table. */
__attribute__((section(".boot_info"), used)) const struct {
    char magic[12];
    uint32_t version;
    uint32_t app_base;
} g_boot_info = { "HAYBOX-BOOT", BOOT_VERSION, APP_BASE };

static void delay_cycles(uint32_t n) {
    while (n--) {
        __NOP();
    }
}

__attribute__((noreturn)) static void enter_rom_dfu(void) {
    // Reset-default clocks (we may have been started by the ROM's own "leave DFU" with its
    // clock setup still active).
    RCC->CR |= RCC_CR_HSION;
    while (!(RCC->CR & RCC_CR_HSIRDY)) {
    }
    RCC->CFGR = 0;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_HSI) {
    }
    RCC->CR &= ~(RCC_CR_PLLON | RCC_CR_HSEON | RCC_CR_CSSON | RCC_CR_HSEBYP);
    RCC->CFGR2 = 0;
    RCC->CIR = 0;

    // Map system memory at 0 like BOOT0 would, and enter it as if from reset: VTOR = 0 and
    // interrupts enabled (its USB DFU is interrupt driven and it doesn't set either itself).
    RCC->APB2ENR |= RCC_APB2ENR_SYSCFGEN;
    SYSCFG->CFGR1 = (SYSCFG->CFGR1 & ~SYSCFG_CFGR1_MEM_MODE) | SYSCFG_CFGR1_MEM_MODE_0;
    const uint32_t *rom = (const uint32_t *)SYSTEM_MEMORY;
    SCB->VTOR = 0;
    __DSB();
    __ISB();
    __set_MSP(rom[0]);
    __enable_irq();
    ((void (*)(void))rom[1])();
    for (;;) {
    }
}

static void Fault_Handler(void) {
    enter_rom_dfu();
}

/* Start (PD2), read the way the app does: PB12/PB13 are board straps, both low means the
 * switches are active-high, otherwise active-low. */
static int start_held(void) {
    const uint32_t gpio_clocks = RCC_AHBENR_GPIOBEN | RCC_AHBENR_GPIODEN;
    const uint32_t ahbenr = RCC->AHBENR;
    RCC->AHBENR = ahbenr | gpio_clocks;
    const uint32_t pupdr_b = GPIOB->PUPDR, pupdr_d = GPIOD->PUPDR;
    // Pins are inputs after reset; just add the pull-ups.
    GPIOB->PUPDR = (pupdr_b & ~(0xFu << 24)) | (0x5u << 24); // PB12, PB13
    GPIOD->PUPDR = (pupdr_d & ~(0x3u << 4)) | (0x1u << 4);   // PD2
    delay_cycles(400);                                        // ~50 us at 8 MHz to settle

    const int active_high = !(GPIOB->IDR & (1u << 12)) && !(GPIOB->IDR & (1u << 13));
    // Require it on every one of 16 samples over ~2 ms, so a bounce doesn't count.
    int held = 1;
    for (int i = 0; i < 16 && held; i++) {
        held = (((GPIOD->IDR >> 2) & 1u) != 0) == active_high;
        delay_cycles(1000);
    }

    GPIOB->PUPDR = pupdr_b;
    GPIOD->PUPDR = pupdr_d;
    RCC->AHBENR = ahbenr;
    return held;
}

static int app_valid(void) {
    const uint32_t sp = ((const uint32_t *)APP_BASE)[0];
    const uint32_t pc = ((const uint32_t *)APP_BASE)[1];
    const int sp_ok = (sp >= 0x20000400u && sp <= 0x20010000u) ||
                      (sp >= 0x10000400u && sp <= 0x10004000u);
    const int pc_ok = (pc & 1u) && pc > APP_BASE && pc < APP_END;
    return sp_ok && pc_ok && (sp & 3u) == 0;
}

__attribute__((naked, noreturn)) void Reset_Handler(void) {
    // Also reached from the ROM's "leave DFU" / go command, which doesn't load SP for us.
    __asm volatile(
        "ldr r0, =_estack \n"
        "mov sp, r0       \n"
        "b boot_main      \n");
}

__attribute__((noreturn, used)) void boot_main(void) {
    SCB->VTOR = (uint32_t)g_boot_vectors;

    volatile uint32_t *dfu_flag = (volatile uint32_t *)DFU_FLAG_ADDR;
    if (*dfu_flag == DFU_MAGIC) {
        *dfu_flag = 0;
        enter_rom_dfu();
    }
    if (start_held() || !app_valid()) {
        enter_rom_dfu();
    }

    const uint32_t *app = (const uint32_t *)APP_BASE;
    SCB->VTOR = APP_BASE;
    __DSB();
    __ISB();
    __set_MSP(app[0]);
    ((void (*)(void))app[1])();
    for (;;) {
    }
}
