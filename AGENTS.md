<!-- lore:begin -->
## Lore 个人知识库
仅在当前客户端是 codex 时执行本段。在项目工作目录运行命令。下文的 LORE 表示以下命令前缀：

    '/Users/bella/.nvm/versions/node/v24.15.0/bin/node' '/Users/bella/CodeBase/lore/src/lore/cli.js' '--home' '/Users/bella/.lore'

1. 新对话开始处理任务前，运行 `LORE session start --agent codex`。如果用户明确指定场景，加 `--scope 场景ID`。同一对话只创建一次会话，记住本次返回的 data.id 和 epoch。
2. 随即运行 `LORE context --session 会话ID --expected-epoch 版本号`，读取 required 里的规则。按任务需要用 `LORE search 关键词 --session 会话ID` 和 `LORE read 条目ID --session 会话ID` 查正文。
3. 场景改变时运行 `LORE session switch 会话ID --scope 新场景ID`；对话被压缩后运行 `LORE session refresh 会话ID`。用返回的 epoch 重新取 context。
4. 用户明确结束本次任务时可用 `LORE session close 会话ID` 关闭会话。需要保留用户纠正时先确认摘录。记录纠正、失败或修复时，用 `LORE capture --file -` 从标准输入提交事件 JSON：session_id、scope_id、task_id、kind、source（adapter、稳定的 record_id）、payload（excerpt 摘要）。同一记录重试时沿用原 ID。
<!-- lore:end -->
