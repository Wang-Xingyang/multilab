# MultiLab 是什么

很多人用 AI 学习时，只能读文字回复、看它生成的网页，或者另开 IDE 自己写代码，交互都不够顺手。

MultiLab 想换一种方式，用**教程包**来组织教学内容，再把它播放出来。这样你可以在一个界面里读讲解、看可视化的互动网页、写代码、运行代码和检查结果，学完一个步骤还能紧接着进入下一步。

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">内容</span><strong>教程包</strong></div>
<p>教程包按步骤组织内容，每一步都有讲解、起始文件、代码和互动网页。它既可以是一个目录，也可以打包成 <code>.mlab</code> 文件，本质是 zip 压缩包，方便分享给别人。</p>
<div class="md-tags"><span class="md-tag">分步教学</span><span class="md-tag">zip 压缩包</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">界面</span><strong>播放器</strong></div>
<p>播放器是运行在你电脑上的网页应用，负责展示步骤、编辑文件和保存进度。它没有运行环境，也不执行代码，只会把命令和检查交给实验机，并显示结果。</p>
<div class="md-tags"><span class="md-tag">集中播放</span><span class="md-tag">界面与进度</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">执行</span><strong>实验机</strong></div>
<p>实验机是真正执行命令的机器，运行环境和工具链都由你自己准备。你可以用本机 Linux/WSL，或通过 SSH 连接远程机器，播放器只探测工具版本，不负责安装。</p>
<div class="md-tags"><span class="md-tag">真实执行</span><span class="md-tag">本机或 SSH</span></div>
</div>
</div>

<div class="md-callout">
<p>教程包提供内容，播放器负责界面和交互，实验机负责真实执行。</p>
</div>

# MultiLab 怎么用

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">01</span><strong>选择教程</strong></div>
<p>你可以在播放器里选择一个教程包，按步骤阅读文字讲解和互动网页。</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">02</span><strong>编辑与运行</strong></div>
<p>你在编辑器里修改代码，然后点运行，命令交给实验机执行，终端面板会显示返回的输出。</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">03</span><strong>检查与保存</strong></div>
<p>你点检查，检查脚本会在实验机上运行，播放器会根据返回结果显示是否通过并保存进度。</p>
</div>
</div>

没有连接实验机时，你可以阅读教程和静态预览页，但不能运行命令或检查。播放器不在浏览器里执行教程代码，也不安装工具或创建环境。

# 安全提醒与免责声明

<div class="md-callout">
<p>教程包里的脚本会在实验机上真实执行，可能改动系统或文件。请只在有权操作、愿意承担后果的机器上使用，后果由使用者自行承担。</p>
<p><strong>实验机没有沙箱。</strong>本机实验机以你的系统用户执行命令，远程实验机以登录用户执行，可能改动远程机器。不熟悉的教程请放到虚拟机或容器里运行。</p>
<p><strong>修改不会自动回滚。</strong>重做和解答只恢复实验机工作区里的文件，不会撤销已经执行的命令对系统的修改，重要数据请先备份。</p>
<p><strong>他人教程包需要先审查。</strong>运行、检查、预览脚本都会真实执行，可能包含恶意脚本，使用前你需要自己检查或让 AI 审查，来源不明时不要运行。</p>
<p><strong>服务默认无鉴权。</strong>它只监听 <code>127.0.0.1</code>，请不要暴露公网，远程访问时请使用 SSH 隧道。</p>
<p><strong>许可证。</strong>MultiLab 以 MIT 许可证“按现状”提供，不附带担保，详情见品牌菜单“关于 MultiLab”。</p>
</div>

## 接下来

<div class="md-callout">
<p>当前教程是仓库内置的欢迎教程，只需要实验机提供 <code>bash</code>，第 4 步会编辑并运行一个 shell 脚本。</p>
</div>

第 2 步会带你认识界面，第 3 步会介绍新用户设置、存档与教程包，第 4 步会带你编辑、运行与检查。
