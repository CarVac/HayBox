#include "flash.hpp"

#include <stm32f3xx.h>

static void flash_unlock() {
    if (FLASH->CR & FLASH_CR_LOCK) {
        FLASH->KEYR = 0x45670123;
        FLASH->KEYR = 0xCDEF89AB;
    }
}

static void flash_lock() {
    FLASH->CR |= FLASH_CR_LOCK;
}

static bool flash_wait() {
    while (FLASH->SR & FLASH_SR_BSY) {
    }
    bool ok = !(FLASH->SR & (FLASH_SR_PGERR | FLASH_SR_WRPERR));
    // Clear EOP and error flags (write 1 to clear).
    FLASH->SR = FLASH_SR_EOP | FLASH_SR_PGERR | FLASH_SR_WRPERR;
    return ok;
}

bool flash_erase(uint32_t addr, size_t len) {
    if (len == 0) {
        return true;
    }
    uint32_t first = addr & ~(FLASH_PAGE_SIZE_BYTES - 1);
    uint32_t end = addr + len;

    flash_unlock();
    bool ok = flash_wait();
    for (uint32_t page = first; ok && page < end; page += FLASH_PAGE_SIZE_BYTES) {
        FLASH->CR |= FLASH_CR_PER;
        FLASH->AR = page;
        FLASH->CR |= FLASH_CR_STRT;
        ok = flash_wait();
        FLASH->CR &= ~FLASH_CR_PER;
    }
    flash_lock();
    return ok;
}

bool flash_program(uint32_t addr, const uint8_t *data, size_t len) {
    if (addr & 1) {
        return false;
    }
    flash_unlock();
    bool ok = flash_wait();
    FLASH->CR |= FLASH_CR_PG;
    for (size_t i = 0; ok && i < len; i += 2) {
        uint16_t half = data[i] | ((i + 1 < len ? data[i + 1] : 0xFF) << 8);
        *(volatile uint16_t *)(addr + i) = half;
        ok = flash_wait() && *(volatile uint16_t *)(addr + i) == half;
    }
    FLASH->CR &= ~FLASH_CR_PG;
    flash_lock();
    return ok;
}
