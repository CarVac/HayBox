/* Shared section layout for the STM32F303xE. Included after a MEMORY block that defines
 * FLASH, CONFIG (config storage), RAM (64K SRAM) and CCMRAM (16K). */

ENTRY(Reset_Handler)

_estack = ORIGIN(RAM) + LENGTH(RAM);

/* Last 32 KB of flash: saved configuration (HAL/stm32f3/src/core/Persistence.cpp). */
_config_storage_start = ORIGIN(CONFIG);
_config_storage_end = ORIGIN(CONFIG) + LENGTH(CONFIG);
_min_stack_size = 0x1000;

SECTIONS
{
    .isr_vector :
    {
        . = ALIGN(4);
        KEEP(*(.isr_vector))
        . = ALIGN(4);
    } > FLASH

    .text :
    {
        . = ALIGN(4);
        *(.text)
        *(.text*)
        *(.glue_7)
        *(.glue_7t)
        *(.eh_frame)
        KEEP(*(.init))
        KEEP(*(.fini))
        . = ALIGN(4);
        _etext = .;
    } > FLASH

    .rodata :
    {
        . = ALIGN(4);
        *(.rodata)
        *(.rodata*)
        . = ALIGN(4);
    } > FLASH

    .ARM.extab : { *(.ARM.extab* .gnu.linkonce.armextab.*) } > FLASH
    .ARM :
    {
        __exidx_start = .;
        *(.ARM.exidx*)
        __exidx_end = .;
    } > FLASH

    .preinit_array :
    {
        PROVIDE_HIDDEN(__preinit_array_start = .);
        KEEP(*(.preinit_array*))
        PROVIDE_HIDDEN(__preinit_array_end = .);
    } > FLASH
    .init_array :
    {
        PROVIDE_HIDDEN(__init_array_start = .);
        KEEP(*(SORT(.init_array.*)))
        KEEP(*(.init_array*))
        PROVIDE_HIDDEN(__init_array_end = .);
    } > FLASH
    .fini_array :
    {
        PROVIDE_HIDDEN(__fini_array_start = .);
        KEEP(*(SORT(.fini_array.*)))
        KEEP(*(.fini_array*))
        PROVIDE_HIDDEN(__fini_array_end = .);
    } > FLASH

    _sidata = LOADADDR(.data);

    /* .data also carries .ramfunc: timing-critical code (joybus) runs from SRAM so flash
     * wait states and prefetch misses can't disturb bit timing. */
    .data :
    {
        . = ALIGN(4);
        _sdata = .;
        *(.data)
        *(.data*)
        *(.ramfunc)
        *(.ramfunc*)
        . = ALIGN(4);
        _edata = .;
    } > RAM AT> FLASH

    .bss (NOLOAD) :
    {
        . = ALIGN(4);
        _sbss = .;
        __bss_start__ = _sbss;
        *(.bss)
        *(.bss*)
        *(COMMON)
        . = ALIGN(4);
        _ebss = .;
        __bss_end__ = _ebss;
    } > RAM

    /* Heap runs from here up to the stack reservation (see _sbrk). */
    ._heap_stack (NOLOAD) :
    {
        . = ALIGN(8);
        PROVIDE(end = .);
        PROVIDE(_end = .);
        _heap_start = .;
        . = . + _min_stack_size;
        . = ALIGN(8);
    } > RAM

    /* CCM RAM is never initialised by startup code, so values survive a system reset.
     * Used for the "reboot into ROM DFU" flag. */
    .noinit_ccm (NOLOAD) :
    {
        . = ALIGN(4);
        *(.noinit_ccm)
        *(.noinit_ccm*)
    } > CCMRAM

    .ARM.attributes 0 : { *(.ARM.attributes) }
}

/* Boot stubs read the reboot-to-DFU flag at a fixed address. */
ASSERT(g_dfu_request == ORIGIN(CCMRAM), "g_dfu_request must be at the start of CCM RAM")
