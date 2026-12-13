# 修正

- src/export/csv.ts: 数式として読まれる先頭文字のセルに `'` を付ける
- tests/export/csv.test.ts: CSV インジェクションのテストを追加（計 4件。すべて成功）