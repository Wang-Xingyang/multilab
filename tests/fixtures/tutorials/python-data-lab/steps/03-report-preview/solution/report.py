import json
import os
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

CSV_PATH = Path(__file__).with_name("data") / "scores.csv"

INDEX_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>成绩报告</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<main class="shell">
  <header class="hero">
    <div>
      <p class="eyebrow">python-data-lab · report.py</p>
      <h1>成绩报告</h1>
      <p class="subtitle">数据来自工作区 data/scores.csv；资源来自预览侧目录</p>
    </div>
    <span class="pill" id="status">加载中</span>
  </header>
  <section class="stats" id="stats"></section>
  <section class="main">
    <div class="card chart-card">
      <div class="card-head"><strong>各成员成绩</strong><span class="hint">matplotlib PNG</span></div>
      <img src="scores.png" alt="成绩柱状图">
    </div>
    <div class="card table-card">
      <div class="card-head"><strong>记录</strong><span class="hint" id="count"></span></div>
      <div class="table-wrap"><table id="rows"></table></div>
    </div>
  </section>
  <footer class="foot">平均分 <strong id="mean-foot"></strong> · 所有资源均使用相对路径加载</footer>
</main>
<script src="app.js"></script>
</body>
</html>
"""

STYLE_CSS = """* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; min-height: 100%; background: var(--ml-bg, #14171d); color: var(--ml-text, #e6edf7); font: 13px/1.45 var(--ml-font-ui, system-ui, sans-serif); }
body { padding: 12px 14px; }
.shell { max-width: 1120px; margin: 0 auto; display: flex; flex-direction: column; gap: 10px; }
.hero { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.eyebrow { margin: 0 0 2px; color: var(--ml-text-dim, #9aa7b8); font-size: 11px; letter-spacing: .04em; text-transform: uppercase; }
h1 { margin: 0; font-size: 19px; }
.subtitle { margin: 3px 0 0; color: var(--ml-text-dim, #9aa7b8); font-size: 12px; }
.pill { flex: none; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--ml-border, #2f3a4a); background: var(--ml-surface-2, #223042); color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
.pill.ok { color: var(--ml-success, #4ec9b0); border-color: var(--ml-success, #4ec9b0); }
.stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.stat { border: 1px solid var(--ml-border, #2f3a4a); border-radius: var(--ml-radius, 8px); background: var(--ml-surface, #1b2230); padding: 8px 10px; }
.stat span { display: block; color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
.stat strong { font-size: 19px; color: var(--ml-accent, #3b9ec7); }
.main { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, .95fr); gap: 10px; flex: 1; min-height: 0; }
.card { border: 1px solid var(--ml-border, #2f3a4a); border-radius: var(--ml-radius, 8px); background: var(--ml-surface, #1b2230); padding: 10px 11px; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.hint { color: var(--ml-text-dim, #9aa7b8); font-size: 11px; }
.chart-card img { width: 100%; max-height: 260px; object-fit: contain; border-radius: var(--ml-radius, 6px); background: var(--ml-surface-2, #223042); }
.table-wrap { overflow: auto; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 5px 7px; border-bottom: 1px solid var(--ml-border, #2f3a4a); }
th { color: var(--ml-text-dim, #9aa7b8); font-weight: 500; }
td:last-child, th:last-child { text-align: right; font-variant-numeric: tabular-nums; }
.foot { color: var(--ml-text-dim, #9aa7b8); font-size: 12px; }
.foot strong { color: var(--ml-success, #4ec9b0); }
@media (max-width: 700px) { .main { grid-template-columns: minmax(0, 1fr); } }
"""

APP_JS = """async function init() {
  const response = await fetch("data.json");
  const data = await response.json();
  const stats = document.getElementById("stats");
  const entries = [
    ["平均分", data.mean],
    ["最高分", data.highest],
    ["最低分", data.lowest],
  ];
  for (const [label, value] of entries) {
    const card = document.createElement("div");
    card.className = "stat";
    const name = document.createElement("span");
    name.textContent = label;
    const strong = document.createElement("strong");
    strong.textContent = String(value);
    card.append(name, strong);
    stats.appendChild(card);
  }
  const rows = document.getElementById("rows");
  const head = document.createElement("tr");
  for (const text of ["成员", "成绩"]) {
    const th = document.createElement("th");
    th.textContent = text;
    head.appendChild(th);
  }
  rows.appendChild(head);
  for (const row of data.rows) {
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = row.name;
    const score = document.createElement("td");
    score.textContent = String(row.score);
    tr.append(name, score);
    rows.appendChild(tr);
  }
  document.getElementById("count").textContent = `${data.rows.length} 条`;
  document.getElementById("mean-foot").textContent = String(data.mean);
  const pill = document.getElementById("status");
  pill.textContent = "已生成";
  pill.className = "pill ok";
}

init().catch(error => {
  const pill = document.getElementById("status");
  if (pill) pill.textContent = `加载失败：${error.message}`;
});
"""


def main():
    out_dir = os.environ.get("MULTILAB_PREVIEW_DIR")
    if not out_dir:
        raise SystemExit("MULTILAB_PREVIEW_DIR 未设置；请在播放器里点击预览")
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    frame = pd.read_csv(CSV_PATH)
    rows = [
        {"name": str(name), "score": int(score)}
        for name, score in zip(frame["name"].tolist(), frame["score"].tolist())
    ]
    scores = frame["score"].to_numpy()
    mean = round(float(np.mean(scores)), 1)
    highest = int(np.max(scores))
    lowest = int(np.min(scores))

    fig, ax = plt.subplots(figsize=(6.3, 2.9), dpi=100)
    fig.patch.set_alpha(0)
    ax.set_facecolor("none")
    colors = ["#3b9ec7" if value >= mean else "#6b7a90" for value in scores]
    ax.bar(frame["name"].tolist(), scores, color=colors, width=0.6)
    ax.axhline(mean, color="#4ec9b0", linestyle="--", linewidth=1.2, label=f"mean {mean}")
    ax.set_ylim(0, 100)
    ax.set_ylabel("score", color="#9aa7b8")
    ax.tick_params(colors="#9aa7b8", labelsize=9)
    for spine in ax.spines.values():
        spine.set_color("#2f3a4a")
    ax.legend(loc="upper left", fontsize=8, frameon=False, labelcolor="#9aa7b8")
    fig.tight_layout()
    fig.savefig(out / "scores.png", transparent=True)
    plt.close(fig)

    summary = {"mean": mean, "highest": highest, "lowest": lowest, "rows": rows}
    (out / "data.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out / "style.css").write_text(STYLE_CSS, encoding="utf-8")
    (out / "app.js").write_text(APP_JS, encoding="utf-8")
    (out / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    print(f"generated preview: {out}")


if __name__ == "__main__":
    main()
