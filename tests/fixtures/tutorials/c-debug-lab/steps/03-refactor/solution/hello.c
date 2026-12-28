#include <stdio.h>

void print_greeting(const char *name) {
    printf("Hello, %s!\n", name);
    printf("Welcome to C Lab.\n");
}

int main(void) {
    print_greeting("C Lab");
    return 0;
}
