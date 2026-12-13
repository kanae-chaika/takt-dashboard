# 計画

## 要件
- 絞り込みの条件を URL のクエリ文字列に書く
- URL を開いたら、その条件で絞り込む

## 変更するファイル
- src/pages/list.vue
- src/filters/query.ts（新規）

## テスト
- 条件と URL の行き来・不正な値の無視