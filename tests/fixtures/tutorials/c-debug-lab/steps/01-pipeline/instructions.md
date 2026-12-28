# 看 C 程序的构建管线

这一步是讲解步骤，只有教程面板和预览面板，没有编辑面板和终端面板。进入步骤后会自动显示教程包里的静态预览页；点底栏 **预览** 会重新加载它。预览页里的 **单步**、**自动播放**、**重置** 都在页面内部，不是播放器底栏。

<div class="md-callout">
<strong>先看结果</strong>
<span>预览页把 hello.c 的五个阶段拆开显示：源文件、预处理、编译、汇编、链接和运行。点单步时，右侧 inspector 会同步显示工具、产物和耗时。</span>
</div>

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">01</span><strong>预处理</strong></div>
<p>展开头文件和宏，得到完整的编译单元。</p>
<div class="md-tags"><span class="md-tag">gcc -E</span><span class="md-tag">hello.i</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">02</span><strong>编译</strong></div>
<p>把 C 代码翻译成带符号表的汇编文件。</p>
<div class="md-tags"><span class="md-tag">gcc -S</span><span class="md-tag">hello.s</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">03</span><strong>汇编与链接</strong></div>
<p>生成目标文件，再和 libc 的 printf 合并成可执行文件。</p>
<div class="md-tags"><span class="md-tag">as</span><span class="md-tag">ld</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">04</span><strong>运行与调试</strong></div>
<p>操作系统加载可执行文件；出错时可以用 gdb 观察变量和单步执行。</p>
<div class="md-tags"><span class="md-tag">stdout</span><span class="md-tag">gdb</span></div>
</div>
</div>

<table class="md-table">
<thead>
<tr><th>阶段</th><th>常用命令</th><th>产物</th><th>常见错误</th></tr>
</thead>
<tbody>
<tr><td>预处理</td><td><code>gcc -E hello.c -o hello.i</code></td><td><code>hello.i</code></td><td>找不到头文件</td></tr>
<tr><td>编译</td><td><code>gcc -S hello.i -o hello.s</code></td><td><code>hello.s</code></td><td>语法错误</td></tr>
<tr><td>汇编</td><td><code>gcc -c hello.c -o hello.o</code></td><td><code>hello.o</code></td><td>符号重复或未定义</td></tr>
<tr><td>链接</td><td><code>gcc hello.o -o /tmp/demo</code></td><td>可执行文件</td><td>缺少链接库</td></tr>
</tbody>
</table>

预览页由 `preview/index.html`、`style.css`、`app.js` 和 `stages.json` 组成，是教程包内的静态资源，和工作区文件无关；它使用播放器注入的 `--ml-*` 主题变量，可以在明暗主题下切换。讲解步骤不需要编辑，也不会生成存档。下一步会打开编辑器，写第一个 C 程序。
