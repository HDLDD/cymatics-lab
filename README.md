# 声形实验室 · Cymatics Lab

用真实音频频谱与圆膜驻波模态驱动三维金属细沙、共振液面和磁流体，探索声音的几何。音频只在浏览器本地处理，不上传。

**在线访问：**
- GitHub Pages：https://hdldd.github.io/cymatics-lab/
- 国内直连镜像：http://114.132.102.121:8000/cymatics-lab/

## 功能

- **三种共振介质**：金属细沙、共振液面、磁流体；GPU 粒子/网格实时渲染，可切换精细/均衡精度。
- **四种信号来源**：单频与扫频、本地音频文件、系统声音（桌面 Chrome/Edge 共享屏幕音频）、麦克风。
- **实时声学分析**：8192 点 FFT、dBFS 对数频谱、时域波形、强谱峰、二维波节分析与模态刻度。
- **模态与预设**：基于圆膜本征模态 ψ(r,θ)=Jₙ(αₙₘr)cos(nθ)，可自动追踪模态或手动固定 (n, m)；内置六瓣沙纹、同心涟漪、十瓣星芒、黑色棘冠四个预设。
- **实验体验**：三维视角旋转/缩放/复位、俯视图、全屏、画中画悬浮窗、保存图像、高级参数面板（振幅/阻尼/灵敏度/AGC/渲染精度）。
- **内置音轨**：3 条原创合成测试音轨；另有 4 首公有领域/开放授权古典录音（署名与许可见页面说明及 `public/test-audio/classical/授权与来源.txt`）。

## 本地开发

需要 Node.js `^22.13.0 || >=24.0.0`。

```sh
npm ci
npm run dev      # Vite 开发预览
npm run build    # 类型检查并生成 dist/
npm run preview  # 预览生产构建
npm test         # Node 自带测试
```

`npm run build` 会以 `scripts/build.mjs` 固定生产模式输出到 `dist/`，资源使用相对路径（`base: "./"`），可直接部署在任意子路径。

## 部署

本仓库使用 GitHub Pages：

- `main` 分支：完整源码。
- `gh-pages` 分支：`dist/` 构建产物，GitHub Pages 从这里发布。

更新线上版本：

```sh
npm run build
# 将 dist/ 内容推送到 gh-pages 分支（或使用仓库内脚本/手动复制）
```

## 目录

- `src/`：React 19 + TypeScript 页面与 Three.js 渲染逻辑（`src/lab/` 为声学、模态、HUD、悬浮窗等模块）。
- `public/test-audio/`：内置测试音轨与古典录音（含授权说明）。
- `tests/`：Node 单元测试与 Playwright 浏览器回归脚本。
- `scripts/`：构建与 Node 版本检查。
- `functions/`、`dev/`：Qoder Sites 模板遗留的可选 Function 示例，当前静态站未使用。

## 音频授权

- 原创合成测试音轨（`bass-bloom`、`chord-drift`、`pulse-grid`）：项目原创。
- 古典录音：肖邦夜曲（CC0）、莫扎特 K525（公有领域）、维瓦尔第《春》（John Harrison 与 WSU Chamber Players，CC BY-SA 3.0）、巴赫 BWV565（James Kibbie，CC BY-NC-ND 3.0）。仅用于个人学习与非商业实验，完整来源与署名见 `public/test-audio/classical/授权与来源.txt`。

## 技术栈

React 19、TypeScript、Vite 8、Tailwind CSS 4、Three.js 0.187、Radix UI / shadcn 组件、lucide-react。
