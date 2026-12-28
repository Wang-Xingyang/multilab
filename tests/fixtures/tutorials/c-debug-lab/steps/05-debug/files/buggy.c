#include <stdio.h>

int main(void) {
    int n = 5;
    int sum = 0;
    // BUG: 循环边界少算了最后一个数
    for (int i = 1; i < n; i++) {
        sum += i;
    }
    printf("sum = %d\n", sum);
    return 0;
}
