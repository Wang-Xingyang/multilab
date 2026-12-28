#include <stdio.h>

int count_even(const int *values, int n) {
    // TODO: 统计 values 中偶数的个数
    (void)values;
    (void)n;
    return 0;
}

int main(void) {
    int values[] = {1, 2, 4, 7, 8};
    int n = (int)(sizeof(values) / sizeof(values[0]));
    printf("even = %d\n", count_even(values, n));
    return 0;
}
