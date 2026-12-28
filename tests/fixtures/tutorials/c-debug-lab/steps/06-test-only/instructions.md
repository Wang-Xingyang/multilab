# 只有检查命令的步骤

这一步故意只声明了 **检查** 命令，没有运行命令，也没有预览命令：底栏只会出现 **检查**。补全 `validate.c` 里的 `count_even`，统计数组中的偶数个数并打印 `even = 3`。

```c
int count_even(const int *values, int n) {
    int count = 0;
    for (int i = 0; i < n; i++) {
        if (values[i] % 2 == 0) count++;
    }
    return count;
}
```

点 **检查** 后，输出会显示在编辑面板下方的 **检查结果** 面板中；面板可以关闭，也可以拖动上边缘调整高度。文件树里可以看到当前工作区文件。
