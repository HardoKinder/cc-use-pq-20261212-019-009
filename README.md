# 本地案例评审工作台

工作台从申报方交付的 JSON 数组读取申请、附件号与评审意见。一个源可以含有可辨认的完整记录和结尾不完整的材料。工作台保留已完整识别的前缀，并在回执里说明需要补交的材料和原始字节范围。

用 `npm test` 验证三个独立职责的公开行为。用 `npm run acceptance` 运行包含截断、附件修订和两次发文的本地办理示例。

构建后可以运行：

```sh
node dist/src/main.js summary manifest.json 4096 100 20
node dist/src/main.js docket manifest.json 4096 PILOT 100 30
node dist/src/main.js history manifest.json 4096 CASE-A 20 101
node dist/src/main.js issue manifest.json 4096 PILOT 100 12 65536
```

清单为对象数组，每项含 `source` 和 `path`。源名须唯一，路径指向本地合法合成资料。命令的第三项是每次读取的字节数。截止值是虚构记录收到的分钟数。组别为 DEMO、PILOT、FUSION。每份正式评审意见需明确附件及其版本。两位以上独立评审者的有效意见才能产生名次。有效分相同的案例共享名次。

发文完成后可以将输出中的 `receipt` 单独保存。后续读取可用 `verify` 核对原件，或用 `reconsider` 查看晚些时候哪些名次仍由原证据支持。读回缺失不会把原回执静默改成新的结果。
