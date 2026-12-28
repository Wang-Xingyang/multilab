from pathlib import Path
import sys

import numpy as np
import pandas as pd

CSV_PATH = Path(__file__).with_name("data") / "scores.csv"


def main():
    frame = pd.read_csv(CSV_PATH)
    scores = frame["score"].to_numpy()
    print("解释器:", sys.executable)
    # TODO: 计算平均分并打印 平均分: <值>
    print("平均分: 0.0")


if __name__ == "__main__":
    main()
