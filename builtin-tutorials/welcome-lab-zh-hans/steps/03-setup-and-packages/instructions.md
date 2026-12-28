# 新用户设置、存档与教程包

第一次使用 MultiLab，先启动服务、选好教程，再按需要连接实验机。离线时你可以阅读教程和静态预览页，只有运行和检查需要实验机。

## 首次使用清单

| 项目 | 默认或操作 |
| --- | --- |
| 启动服务 | 在 `server/` 运行 `npm install` 和 `npm start`，然后打开 `http://localhost:3000`。 |
| 连接实验机 | 首次启动是离线只读状态，在顶栏**环境**浮层创建本机实验机，或连接远程实验机。 |
| 准备工具 | 播放器只探测不安装，本教程只需要 `bash`，其余工具在实验机上准备。 |
| 教程目录 | 默认读取 `builtin-tutorials/`，其中包含 `welcome-lab-zh-hans` 和 `welcome-lab-en`。 |
| 数据目录 | 进度、步骤存档和导入的教程包保存在 `.multilab-data/`。 |
| 远程访问 | 默认只监听 `127.0.0.1` 且无鉴权，远程访问时请使用 SSH 隧道。 |
| 界面偏好 | 在顶栏切换明暗主题，在品牌菜单切换语言、查看许可证和关于信息。 |

## 教程来源

<div class="md-card-grid">
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">默认</span><strong>内置教程目录</strong></div>
<p>默认读取仓库内的 <code>builtin-tutorials/</code>，不需要额外设置。</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">自定义</span><strong>自定义教程目录</strong></div>
<p>编辑 <code>server/.env</code> 的 <code>TUTORIALS_DIR</code> 并重启服务。<code>TUTORIALS_DIR</code> 指向的目录里，每个含 <code>multilab.json</code> 的子目录都会出现在教程选择器里。</p>
</div>
<div class="md-card">
<div class="md-card-head"><span class="md-kicker">分享</span><strong>导入教程包</strong></div>
<p>在教程选择器底部点“导入教程包”，选择 <code>.mlab</code> 压缩包，导入的教程包保存在 <code>.multilab-data/packages/</code>。</p>
</div>
</div>

相对路径以 `server/` 为基准解析，也可以写绝对路径。`RUNTIME_STATE_DIR`、`PACKAGE_LIBRARY_DIR`、`HOST`、`PORT` 也在同一个文件里配置。

## 安全使用他人教程包

<div class="md-callout">
<p><strong>导入前先审查脚本。</strong><code>.mlab</code> 是 zip 压缩包，里面的运行、检查和预览脚本会以实验机用户身份真实执行，没有沙箱隔离，可能包含恶意脚本。</p>
</div>

- 检查 `multilab.json` 里声明的命令脚本指向哪些文件。
- 检查命令脚本和步骤模板中是否有删除文件、修改系统、安装软件、联网或读取敏感路径的操作。
- 不确定时，先在虚拟机、容器或一次性账号里试运行。

如果发现可疑内容，就不要运行。重做和解答不会撤销命令对系统的修改，重要数据请提前备份。

## 进度与存档

- **步骤存档**。编辑后的文件会按教程和步骤保存在 `.multilab-data/saves/` 中，不同来源的教程包分开存放。
- **继承方式**。**模板模式**只使用本步骤的步骤模板。**沿用存档模式**沿用同一继承链中上一步的存档。**叠加模板模式**在上一步存档基础上补充本步骤模板里缺少的文件，不会覆盖已有文件。
- **进度浮层**。可以查看步骤状态、导出或导入 `.mlab-save` 进度包，也可以清空当前教程进度，清理前建议先导出进度包。
- **重做与解答**。单步可以用**重做**恢复初始模板，或用**解答**替换为参考答案。

## 接下来

- 第 4 步会带你编辑、运行并检查一个 shell 脚本。
- 想编写或打包自己的教程时，可以查看仓库 `docs/`。缺少的工具请按环境浮层提示在实验机上安装。
