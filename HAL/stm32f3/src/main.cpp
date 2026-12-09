#include "board.hpp"

void setup();
void loop();

int main() {
    board_init();
    setup();
    while (true) {
        loop();
    }
}
