#include "board.hpp"

#include "gpio.hpp"

#include <stm32f3xx.h>

uint32_t g_cpu_hz = 8000000;
extern "C" uint32_t SystemCoreClock;
uint32_t SystemCoreClock = 8000000;
bool g_hse_ok = false;

/* ---- ROM DFU entry ------------------------------------------------------------------------ */

#define SYSTEM_MEMORY_BASE 0x1FFFD800u /* STM32F303xD/E, AN2606 */
#define DFU_MAGIC 0xDF00B007u

// CCM RAM is not touched by our startup code, and is unlikely to be used by the Frame1
// bootloader, so this survives the reset in reboot_to_dfu(). A boot stub in front of the app
// (e.g. config/frame1_light/bootloader) may act on it first, so it sits at a fixed address: the
// start of CCM RAM (checked in common.ld).
extern "C" {
__attribute__((section(".noinit_ccm"))) volatile uint32_t g_dfu_request;
}
#define dfu_request g_dfu_request

extern "C" void dfu_check_and_jump(void) {
    if (dfu_request != DFU_MAGIC) {
        return;
    }
    dfu_request = 0;

    // In the app-slot build the Frame1 bootloader runs between the reset and here, and may have
    // left the PLL or USB running. The ROM bootloader expects reset-default clocks.
    RCC->CR |= RCC_CR_HSION;
    while (!(RCC->CR & RCC_CR_HSIRDY)) {
    }
    RCC->CFGR = 0;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_HSI) {
    }
    RCC->CR &= ~(RCC_CR_PLLON | RCC_CR_HSEON | RCC_CR_CSSON | RCC_CR_HSEBYP);
    RCC->CFGR2 = 0;
    RCC->CIR = 0;
    RCC->APB1RSTR = 0xFFFFFFFF;
    RCC->APB1RSTR = 0;
    RCC->APB2RSTR = 0xFFFFFFFF;
    RCC->APB2RSTR = 0;

    // Map system memory at 0x00000000 the way BOOT0 would, then enter it like a reset.
    RCC->APB2ENR |= RCC_APB2ENR_SYSCFGEN;
    SYSCFG->CFGR1 = (SYSCFG->CFGR1 & ~SYSCFG_CFGR1_MEM_MODE) | SYSCFG_CFGR1_MEM_MODE_0;
    const uint32_t *sys = (const uint32_t *)SYSTEM_MEMORY_BASE;

    // Recreate the rest of the reset state the ROM bootloader relies on: VTOR back to 0 (now
    // aliased to system memory) and interrupts enabled. Its USB DFU is interrupt driven, and it
    // never touches VTOR or PRIMASK itself. Every NVIC line is still disabled from reset_c().
    SCB->VTOR = 0;
    __DSB();
    __ISB();
    __set_MSP(sys[0]);
    __enable_irq();
    ((void (*)(void))sys[1])();
    for (;;) {
    }
}

extern "C" void reboot_to_dfu(void) {
    __disable_irq();
    board_usb_pullup(false);
    dfu_request = DFU_MAGIC;
    __DSB();
    NVIC_SystemReset();
}

/* ---- Clocks ------------------------------------------------------------------------------- */

static void clock_init(void) {
    // Fall back to HSI first: a bootloader may have left the PLL running, and the PLL can only
    // be reconfigured while it is off.
    RCC->CR |= RCC_CR_HSION;
    while (!(RCC->CR & RCC_CR_HSIRDY)) {
    }
    RCC->CFGR &= ~RCC_CFGR_SW;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_HSI) {
    }
    RCC->CR &= ~RCC_CR_PLLON;
    while (RCC->CR & RCC_CR_PLLRDY) {
    }

    // 8 MHz crystal on OSC_IN/OSC_OUT (not a bypass clock: the stock firmware uses HSE_ON).
    RCC->CR &= ~RCC_CR_HSEBYP;
    RCC->CR |= RCC_CR_HSEON;
    for (uint32_t timeout = 0; timeout < 500000; timeout++) {
        if (RCC->CR & RCC_CR_HSERDY) {
            g_hse_ok = true;
            break;
        }
    }

    FLASH->ACR = FLASH_ACR_PRFTBE | FLASH_ACR_LATENCY_1; // 2 wait states for 48-72 MHz

    uint32_t cfgr = RCC->CFGR;
    cfgr &= ~(RCC_CFGR_PLLSRC | RCC_CFGR_PLLMUL | RCC_CFGR_HPRE | RCC_CFGR_PPRE1 |
              RCC_CFGR_PPRE2 | RCC_CFGR_USBPRE);
    if (g_hse_ok) {
        // 8 MHz / 1 * 9 = 72 MHz SYSCLK, USB = 72 / 1.5 = 48 MHz (USBPRE = 0).
        RCC->CFGR2 = (RCC->CFGR2 & ~RCC_CFGR2_PREDIV) | RCC_CFGR2_PREDIV_DIV1;
        cfgr |= RCC_CFGR_PLLSRC_HSE_PREDIV | RCC_CFGR_PLLMUL9;
        g_cpu_hz = 72000000;
    } else {
        // No crystal: 8 MHz / 2 * 16 = 64 MHz. USB will not be usable but the console path is.
        RCC->CR &= ~RCC_CR_HSEON;
        RCC->CFGR2 = (RCC->CFGR2 & ~RCC_CFGR2_PREDIV) | RCC_CFGR2_PREDIV_DIV2;
        cfgr |= RCC_CFGR_PLLSRC_HSI_PREDIV | RCC_CFGR_PLLMUL16;
        g_cpu_hz = 64000000;
    }
    cfgr |= RCC_CFGR_HPRE_DIV1 | RCC_CFGR_PPRE1_DIV2 | RCC_CFGR_PPRE2_DIV1;
    RCC->CFGR = cfgr;

    RCC->CR |= RCC_CR_PLLON;
    while (!(RCC->CR & RCC_CR_PLLRDY)) {
    }
    RCC->CFGR = (RCC->CFGR & ~RCC_CFGR_SW) | RCC_CFGR_SW_PLL;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_PLL) {
    }
    SystemCoreClock = g_cpu_hz;
}

/* ---- Timebase ----------------------------------------------------------------------------- */

static void timebase_init(void) {
    // DWT cycle counter for sub-microsecond joybus timing.
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;

    // TIM2 (32-bit) free-running at 1 MHz for micros(). APB1 is HCLK/2, so the timer clock is
    // doubled back to HCLK.
    RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
    RCC->APB1RSTR |= RCC_APB1RSTR_TIM2RST;
    RCC->APB1RSTR &= ~RCC_APB1RSTR_TIM2RST;
    TIM2->PSC = g_cpu_hz / 1000000 - 1;
    TIM2->ARR = 0xFFFFFFFF;
    TIM2->EGR = TIM_EGR_UG;
    TIM2->CR1 = TIM_CR1_CEN;
}

extern "C" uint32_t micros(void) {
    return TIM2->CNT;
}

extern "C" uint32_t millis(void) {
    return TIM2->CNT / 1000;
}

extern "C" void delay_us(uint32_t us) {
    uint32_t start = micros();
    while (micros() - start < us) {
    }
}

extern "C" void delay(uint32_t ms) {
    while (ms--) {
        delay_us(1000);
    }
}

extern "C" void board_init(void) {
    clock_init();
    timebase_init();
    board_gpio_init();
}

/* ---- C/C++ runtime support ---------------------------------------------------------------- */

extern "C" void *_sbrk(ptrdiff_t incr) {
    extern uint8_t _heap_start[];
    extern uint8_t _estack[];
    static uintptr_t heap_end = (uintptr_t)_heap_start;

    // Leave 4 KB below the top of RAM for the stack.
    uintptr_t limit = (uintptr_t)_estack - 0x1000;
    if (heap_end + incr > limit) {
        return (void *)-1;
    }
    uintptr_t prev = heap_end;
    heap_end += incr;
    return (void *)prev;
}

// Keep libstdc++'s exception-throwing operator new (and its unwinder) out of the image.
void *operator new(size_t size) {
    return malloc(size);
}
void *operator new[](size_t size) {
    return malloc(size);
}
void operator delete(void *p) noexcept {
    free(p);
}
void operator delete[](void *p) noexcept {
    free(p);
}
void operator delete(void *p, size_t) noexcept {
    free(p);
}
void operator delete[](void *p, size_t) noexcept {
    free(p);
}

extern "C" void __cxa_pure_virtual(void) {
    for (;;) {
    }
}
