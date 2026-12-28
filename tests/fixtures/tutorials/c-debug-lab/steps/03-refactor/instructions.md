# 把打印逻辑重构为函数

这一步使用 `previous_save` 继承上一步保存的 `hello.c`。请把它重构为一个小函数：

- 声明并实现 `void print_greeting(const char *name)`；
- 函数内先打印 `Hello, <name>!`，再打印 `Welcome to C Lab.`（两行）；
- `main` 调用 `print_greeting("C Lab")` 并返回 0。

检查会同时验证输出和函数定义。完成后保存，检查通过即可解锁下一步。

```c
void print_greeting(const char *name) {
    printf("Hello, %s!\n", name);
    printf("Welcome to C Lab.\n");
}
```
