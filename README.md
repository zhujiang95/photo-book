# mini-family 照片书

小家庭系列模块：融合飞牛相册（NAS `/api/photos` 照片墙），把家庭照片按月整理成可翻阅的照片书。

## 功能

- 相册目录选择（NAS 照片根目录 + 相册子目录），按月分组的响应式照片网格（缩略图加载）
- 点图全屏预览；多选照片后一键生成照片书：每月封面页 + 每页 4 格内容页（≤60 页），左右翻页
- 当前页可导出为 900×1200 图片（APP 内走原生桥保存，浏览器走 download）
- 纯 Web + localStorage（`pb_settings_v1`），与宿主小家庭共享 NAS 数据中心配置与暗色主题基座

## 部署

模块目录整体部署到 NAS 静态目录 `www/modules/photo-book/`；NAS 侧需在 `fpk/app/` 放 `photos_root.txt`（首行填相册根目录绝对路径）。

## 目录结构

```
photo-book/
├── index.html      入口
├── css/style.css   样式（含暗色适配）
└── js/app.js       逻辑
```
