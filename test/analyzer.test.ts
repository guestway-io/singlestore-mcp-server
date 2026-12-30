import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeProfileData } from '../src/profile/analyzer.js';

const analyze = (text_profile: string) => {
  const { summary, suggestions } = analyzeProfileData({ query_info: { text_profile } });
  return { bottlenecks: summary.bottlenecks, issues: suggestions.map((s) => s.issue) };
};

describe('analyzeProfileData', () => {
  it('reads numbers with thousands separators', () => {
    const { bottlenecks, issues } = analyze(
      'HashGroupBy [COUNT(*) AS c] actual_rows: 16 exec_time: 7,122ms start_time: [00:00:00.435, 00:00:00.436] memory_usage: 1,048,576.050 KB\n' +
        'ColumnStoreScan db.big actual_rows: 352,488 exec_time: 430ms\n' +
        ' [actual_rows: 352,488 | max:176,422 at partition_6, average: 44,061.000000, std dev: 76,315.942528]',
    );
    assert.deepEqual(bottlenecks, ['HashGroupBy (7122 ms)', 'ColumnStoreScan (430 ms)']);
    assert.deepEqual(issues, ['High memory usage (1024 MB)', 'Significant data skew detected in partition 6']);
  });

  it('asks for an index only when a real table is scanned', () => {
    assert.deepEqual(analyze('TableScan 0tmp AS x_1 storage:list stream:yes').issues, []);
    assert.deepEqual(analyze('ColumnStoreScan db.big, SORT KEY id').issues, []);
    assert.deepEqual(analyze('TableScan db.t, PRIMARY KEY (id)').issues, ['Full table scan detected']);
  });
});
