# data

本目录存放 ConceptMatrix 的 XML 数据。

- `examples/`：示例数据，随代码库提交，由服务器在首次启动时复制到运行时目录。
- `global.xml`、`workspace_*.xml`：运行时用户数据，服务器启动后从示例初始化生成，已加入 `.gitignore`，不随代码库上传。
