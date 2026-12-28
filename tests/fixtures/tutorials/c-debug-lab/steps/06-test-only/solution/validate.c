#include <stdio.h>

int count_even(const int *values, int n) {
    int count = 0;
    for (int i = 0; i < n; i++) {
        if (values[i] % 2 == 0) count++;
    }
    return count;
}

int main(void) {
    int values[] = {1, 2, 4, 7, 8};
    int n = (int)(sizeof(values) / sizeof(values[0]));
    printf("even = %d\n", count_even(values, n));
    return 0;
}
