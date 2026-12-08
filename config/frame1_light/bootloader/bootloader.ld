/* Frame1 Light boot stub (boot.c). Lives in the first flash pages; the region up to 0x08020000
 * is reserved for it (the factory Frame1 bootloader used the same 128 KB). */
MEMORY
{
    FLASH (rx)  : ORIGIN = 0x08000000, LENGTH = 8K
    RAM (xrw)   : ORIGIN = 0x20000000, LENGTH = 64K
}

ENTRY(Reset_Handler)
_estack = ORIGIN(RAM) + LENGTH(RAM);

SECTIONS
{
    .isr_vector : { KEEP(*(.isr_vector)) } > FLASH
    .boot_info 0x08000040 : { KEEP(*(.boot_info)) } > FLASH
    .text : { *(.text*) *(.rodata*) . = ALIGN(4); } > FLASH
    .data : { *(.data*) } > RAM AT > FLASH
    .bss : { *(.bss*) *(COMMON) } > RAM
    /DISCARD/ : { *(.ARM.exidx*) *(.comment) }
}

ASSERT(SIZEOF(.isr_vector) == 0x40, "vector table must end where .boot_info starts")
ASSERT(SIZEOF(.data) == 0 && SIZEOF(.bss) == 0, "the boot stub must not use static RAM")
