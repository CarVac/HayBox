#ifndef _HAL_STDLIB_HPP
#define _HAL_STDLIB_HPP

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "board.hpp"

typedef unsigned int uint;

// Arduino-style helpers used by the platform-independent HayBox code. Plain auto return so the
// result is a value: a decltype(a < b ? a : b) return type would be a reference to a by-value
// parameter.
template <typename T, typename U> constexpr auto min(T a, U b) {
    return a < b ? a : b;
}
template <typename T, typename U> constexpr auto max(T a, U b) {
    return a > b ? a : b;
}

#endif
