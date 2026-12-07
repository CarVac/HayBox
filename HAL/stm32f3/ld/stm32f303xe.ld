/* STM32F303xE, image at the start of flash (0x08000000). The last 32 KB are reserved for
 * the saved configuration. */
MEMORY
{
    FLASH (rx)   : ORIGIN = 0x08000000, LENGTH = 480K
    CONFIG (r)   : ORIGIN = 0x08078000, LENGTH = 32K
    RAM (xrw)    : ORIGIN = 0x20000000, LENGTH = 64K
    CCMRAM (rw)  : ORIGIN = 0x10000000, LENGTH = 16K
}
INCLUDE common.ld
