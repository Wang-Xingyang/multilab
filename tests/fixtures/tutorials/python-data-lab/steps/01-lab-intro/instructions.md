# 环境选择与数据流

这是一个只读讲解步骤。进入步骤后会自动显示静态预览页，点 **预览** 可以重新加载。

本教程声明了 `numpy`、`pandas` 和 `matplotlib` 三个 Python 包，还声明了 `python3` 命令要求。播放器只会**探测**这些依赖，不会安装或创建环境；请确认你机器上已有一个装好这些包的 Python 环境。

<div class="md-callout">
<strong>先设置环境</strong>
<span>点顶栏右侧的 <strong>环境</strong> 打开环境浮层，查看 <strong>运行要求</strong> 与 <strong>Python 环境</strong>。如果当前默认的 <code>python3</code> 缺少 matplotlib 或 pandas，就从下拉框选择一个 conda/venv/kernelspec 环境（例如本机已准备好的 conda 或 venv 环境）；选择会保存到当前教程和实验机。</span>
</div>

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">01</span><strong>探测</strong></div>
<p>环境浮层列出工具与包版本；缺失或版本不符时顶栏环境按钮会变红并显示原因。</p>
<div class="md-tags"><span class="md-tag">python3</span><span class="md-tag">packages.python</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">02</span><strong>运行</strong></div>
<p>命令、终端和笔记本内核都使用选中的解释器；示例脚本会打印实际解释器路径。</p>
<div class="md-tags"><span class="md-tag">PATH</span><span class="md-tag">CONDA_PREFIX</span></div>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">03</span><strong>预览</strong></div>
<p>最后一步的命令会把 HTML、CSS、JS、JSON 和 PNG 图表写入播放器提供的预览侧目录。</p>
<div class="md-tags"><span class="md-tag">MULTILAB_PREVIEW_DIR</span><span class="md-tag">PNG</span></div>
</div>
</div>

预览页本身是包内静态资源，用来展示环境、命令、预览之间的数据流；它和工作区文件无关。下一步会打开 `scores.py` 和 `data/scores.csv`。
