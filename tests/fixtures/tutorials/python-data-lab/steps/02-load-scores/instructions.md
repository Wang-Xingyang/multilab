# 读取成绩并计算平均分

编辑面板打开了 `scores.py`，文件树里还有 `data/scores.csv`。脚本已经读取 CSV 并打印当前解释器路径；请把 TODO 改成计算并打印平均分，例如输出 `平均分: 82.0`。

```python
scores = frame["score"].to_numpy()
print("平均分:", round(float(np.mean(scores)), 1))
```

<div class="md-callout">
<strong>先看环境</strong>
<span>本步骤同时导入了 numpy 和 pandas。如果点 <strong>检查</strong> 时提示找不到模块，请打开顶栏 <strong>环境</strong> 浮层，在 <strong>Python 环境</strong> 里选择已安装这些包的环境，然后再运行或检查。</span>
</div>

点 **运行** 会在终端看到实际使用的 `sys.executable`；点 **检查** 会验证平均分结果并解锁下一步。下一步会继承这里的 `scores.py` 与 `data/scores.csv`。
