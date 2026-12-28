# 拆成头文件与多文件工程

这一步使用 `overlay_template`：它会保留你上一步保存的 `hello.c`，并新增 `include/greet.h` 与 `greet.c`。文件树里也能看到这些文件。

下面这些要求相互配合：

- 在 `include/greet.h` 中声明 `void greet(const char *name);`；
- 在 `greet.c` 中实现 `greet`，依次打印 `Hello, <name>!` 和 `Welcome to C Lab.` 两行；
- 修改继承来的 `hello.c`，包含 `"greet.h"`，在 `main` 中调用 `greet("C Lab")`。

<div class="md-callout">
<strong>关于模板占位文件</strong>
<span>锁定状态和文件预览中的 <code>hello.c</code> 只是占位副本；解锁后你看到的是上一步保存的 <code>hello.c</code>。overlay 不会覆盖已有文件。</span>
</div>

本步骤的 **预览** 命令会编译并运行程序，然后在预览面板显示一段纯文本构建摘要（文件列表、产物与运行输出）。检查会验证 `hello.c` 确实调用了 `greet()` 且 `greet.c` 定义了该函数；通过后会解锁下一步。
