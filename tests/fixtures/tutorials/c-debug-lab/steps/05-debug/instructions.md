# 用 gdb 找循环错误

`buggy.c` 想计算 1 到 5 的和（应该是 15），但现在运行结果是 10。先点 **运行** 观察错误输出，再在终端里用 gdb 定位问题。

**运行** 会把程序编译到 `/tmp/c-debug-buggy`。打开终端面板的交互 shell，执行下面的命令开始调试：

```bash
gdb /tmp/c-debug-buggy
```

进入 gdb 后可以依次尝试：

```text
break main
run
next
print i
print sum
```

观察 `i` 的循环边界，找到循环少算了哪一个数。改完 `buggy.c` 后点 **检查**，检查脚本会重新编译并验证输出是否为 `sum = 15`。
