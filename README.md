# dsh-mnemon-vitality

给 [dsh-mnemon](https://github.com/omdsh-dev/dsh-mnemon) 记忆数据的**只读鲜度审计**插件。设计源自 Agent-Bus 项目的鲜度方程，移植为 DeepSeek Harness（DSH）工具。

> v0.1：只读审计。绝不修改、删除任何记忆数据。

## 功能

安装后 Agent 获得工具 `memory_vitality_audit`：

- **类型化衰减打分**：档案按内容自动归类（错误/争议 ~500 天半衰期、决策/默认 ~200 天、观察 ~50 天），计算鲜度分，给出"建议归档 / 低活跃 / 保持"；
- **干扰检测**：双字 n-gram Jaccard 相似度 ≥ 0.70 的档案对标记为冲突，旧档案列为"已被取代"候选；
- **概况**：运行时记忆条数、最近条目、记忆空间目录状态。

## 鲜度方程

```
Vitality(t) = BaseStrength(类型) × Decay(t, rate类型)
```

| 类型 | 基础权重 | 半衰期 |
|---|---|---|
| error / dispute | 0.85 / 0.90 | ~500 天 |
| decision / finding / default | 0.7 / 0.6 / 0.5 | ~200 天 |
| observation | 0.4 | ~50 天 |

检索续命（每次检索 +0.12）与干扰惩罚（-0.08×相似度）参数已内建，v0.2 起接入检索计数来源。

## 安装

插件目录（本仓库根目录）通过 DSH 插件页"添加插件 → 本地目录"安装；或：

```
dsh plugin --profile <profile> add <本仓库路径>
```

**注意**：本地目录安装时，需先在插件目录执行一次 `npm install`（link 安装不解析依赖）。

存储根在插件配置 `storageRoot` 中设置，默认 `D:\deeepseek harness\记忆`（请改成你自己的 mnemon 存储位置）。

## 设计来源

Agent-Bus（2026-06~08，MIT）：`memory_config.py`（类型化参数）、`memory_events.py`（鲜度方程）、`memory_store.py`（ngram 检索）。

## License

MIT
