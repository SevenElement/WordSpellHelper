# 拼写练习簿

答题出兵的单词拼写练习网页。可以直接打开构建后的 `dist/index.html` 离线使用，也可以通过 GitHub Pages 在线访问。

## 本地构建

需要 Node.js 24。运行 `npm ci`、`npm run typecheck`、`npm run build`，然后打开 `dist/index.html`。

## 在线发布

推送到 `main` 后，GitHub Actions 会构建网页并发布 `dist` 目录。网页中的昵称和练习记录只保存在当前浏览器；本地文件和线上地址各自保存，换浏览器或设备前请在“备份”页面导出，再到新位置恢复。
