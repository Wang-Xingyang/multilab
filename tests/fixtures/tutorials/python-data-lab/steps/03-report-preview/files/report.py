import json
import os
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

CSV_PATH = Path(__file__).with_name("data") / "scores.csv"


def main():
    out_dir = os.environ.get("MULTILAB_PREVIEW_DIR")
    if not out_dir:
        raise SystemExit("MULTILAB_PREVIEW_DIR 未设置；请在播放器里点击预览")

    frame = pd.read_csv(CSV_PATH)
    scores = frame["score"].to_numpy()
    names = frame["name"].tolist()

    # TODO: 计算 mean/highest/lowest，生成 scores.png，并写出
    # index.html、style.css、app.js、data.json 到 Path(out_dir)
    raise SystemExit("TODO: 生成多文件预览尚未实现")


if __name__ == "__main__":
    main()
