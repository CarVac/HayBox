#ifndef _HAL_FLASH_HPP
#define _HAL_FLASH_HPP

#include "stdlib.hpp"

/* Internal flash programming for the STM32F303 (2 KB pages, 16-bit programming). The CPU stalls
 * while a page is erased or written, so only use this outside of console/USB timing-critical
 * code. */

static constexpr uint32_t FLASH_PAGE_SIZE_BYTES = 2048;

/* Erases every page overlapping [addr, addr + len). */
bool flash_erase(uint32_t addr, size_t len);

/* Programs len bytes at addr (must be 2-byte aligned and erased). An odd trailing byte is padded
 * with 0xFF. */
bool flash_program(uint32_t addr, const uint8_t *data, size_t len);

#endif
