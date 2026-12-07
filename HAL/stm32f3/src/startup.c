/* Reset handler and vector table for the STM32F303xE.
 *
 * This image may be entered from the Frame1 factory bootloader rather than from a clean reset,
 * so the reset handler makes no assumptions about core state: it reloads MSP, points VTOR at
 * this image's table, and masks/clears every NVIC interrupt before anything else runs. */

#include <stdint.h>

#include <stm32f3xx.h>

extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
extern void __libc_init_array(void);
extern int main(void);

void reset_c(void);
void dfu_check_and_jump(void);

void Default_Handler(void) {
    __disable_irq();
    for (;;) {
    }
}

__attribute__((naked, noreturn)) void Reset_Handler(void) {
    __asm volatile(
        "cpsid i            \n"
        "ldr r0, =_estack   \n"
        "msr msp, r0        \n"
        "b reset_c          \n");
}

void reset_c(void) {
    extern const uint32_t g_vectors[];
    SCB->VTOR = (uint32_t)g_vectors;

    // Undo anything a bootloader left running.
    SysTick->CTRL = 0;
    for (int i = 0; i < 8; i++) {
        NVIC->ICER[i] = 0xFFFFFFFF;
        NVIC->ICPR[i] = 0xFFFFFFFF;
    }
    __DSB();
    __ISB();

    // Before touching RAM so a pending ROM DFU request is honoured even with a broken image.
    dfu_check_and_jump();

    uint32_t *src = &_sidata;
    for (uint32_t *dst = &_sdata; dst < &_edata;) {
        *dst++ = *src++;
    }
    for (uint32_t *dst = &_sbss; dst < &_ebss;) {
        *dst++ = 0;
    }

    // Enable the FPU (CP10/CP11 full access); the code is built with -mfloat-abi=hard.
    SCB->CPACR |= (0xFu << 20);
    __DSB();
    __ISB();

    __libc_init_array();
    main();
    for (;;) {
    }
}

#define WEAK_HANDLER(name) void name(void) __attribute__((weak, alias("Default_Handler")))

WEAK_HANDLER(NMI_Handler);
WEAK_HANDLER(HardFault_Handler);
WEAK_HANDLER(MemManage_Handler);
WEAK_HANDLER(BusFault_Handler);
WEAK_HANDLER(UsageFault_Handler);
WEAK_HANDLER(SVC_Handler);
WEAK_HANDLER(DebugMon_Handler);
WEAK_HANDLER(PendSV_Handler);
WEAK_HANDLER(SysTick_Handler);
WEAK_HANDLER(USB_HP_CAN_TX_IRQHandler);
WEAK_HANDLER(USB_LP_CAN_RX0_IRQHandler);
/* stm32f303xe.h #defines USBWakeUp_IRQn/Handler to the remapped vector, so the non-remapped
 * wakeup vector (42) gets its own name here. */
WEAK_HANDLER(USBWakeUp_NoRemap_IRQHandler);
WEAK_HANDLER(EXTI3_IRQHandler);
WEAK_HANDLER(USB_HP_IRQHandler);
WEAK_HANDLER(USB_LP_IRQHandler);
WEAK_HANDLER(USBWakeUp_RMP_IRQHandler);

#define NUM_IRQS 85 /* STM32F303xE: SPI4_IRQn = 84 is the last vector */

__attribute__((section(".isr_vector"), used)) const uint32_t g_vectors[16 + NUM_IRQS] = {
    [0] = (uint32_t)&_estack,
    [1] = (uint32_t)Reset_Handler,
    [2] = (uint32_t)NMI_Handler,
    [3] = (uint32_t)HardFault_Handler,
    [4] = (uint32_t)MemManage_Handler,
    [5] = (uint32_t)BusFault_Handler,
    [6] = (uint32_t)UsageFault_Handler,
    [11] = (uint32_t)SVC_Handler,
    [12] = (uint32_t)DebugMon_Handler,
    [14] = (uint32_t)PendSV_Handler,
    [15] = (uint32_t)SysTick_Handler,
    [16 ... 16 + NUM_IRQS - 1] = (uint32_t)Default_Handler,
    [16 + USB_HP_CAN_TX_IRQn] = (uint32_t)USB_HP_CAN_TX_IRQHandler,
    [16 + USB_LP_CAN_RX0_IRQn] = (uint32_t)USB_LP_CAN_RX0_IRQHandler,
    [16 + 42] = (uint32_t)USBWakeUp_NoRemap_IRQHandler,
    [16 + EXTI3_IRQn] = (uint32_t)EXTI3_IRQHandler,
    [16 + USB_HP_IRQn] = (uint32_t)USB_HP_IRQHandler,
    [16 + USB_LP_IRQn] = (uint32_t)USB_LP_IRQHandler,
    [16 + USBWakeUp_RMP_IRQn] = (uint32_t)USBWakeUp_RMP_IRQHandler,
};
