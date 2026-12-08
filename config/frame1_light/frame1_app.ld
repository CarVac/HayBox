/* Frame1 Light app: the boot stub (bootloader/) or the factory Frame1 bootloader occupies
 * 0x08000000-0x0801FFFF and jumps to 0x08020000, where the official Frame1 images are linked
 * too. Updates rewrite only this region. */
MEMORY
{
    FLASH (rx)   : ORIGIN = 0x08020000, LENGTH = 352K
    CONFIG (r)   : ORIGIN = 0x08078000, LENGTH = 32K
    RAM (xrw)    : ORIGIN = 0x20000000, LENGTH = 64K
    CCMRAM (rw)  : ORIGIN = 0x10000000, LENGTH = 16K
}
INCLUDE common.ld
