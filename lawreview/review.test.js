import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildReview, summarize, STATUS } from './review.js';
import { answer, findIntent, findItem } from './chat.js';

const item = (r, id) => r.items.find((it) => it.id === id);

const JAGOK = {
  address: '서울특별시 강남구 자곡동 271-4',
  area: 331,
  sido: '서울특별시',
  zoning: '자연녹지지역',
  zones: '개발제한구역,취락지구',
  use: '근린생활시설',
  qualification: '지정당시거주자',
  roadContact: 4,
};

/* --- 검토서 --- */

test('자곡동 271-4: 자연녹지 20% 가 아니라 GB 취락지구 60% 를 낸다', () => {
  const r = buildReview(JAGOK);
  assert.equal(r.ratios.bcr, 60);
  assert.equal(item(r, 'bcr').value, '60%');
  assert.equal(item(r, 'maxArea').value, '건축면적 198.6㎡ · 연면적 300㎡');
  assert.equal(item(r, 'height').value, '3층 이하');
  // 기준이 미검수라 확정으로 내지 않는다
  assert.equal(item(r, 'bcr').status, STATUS.UNVERIFIED);
});

test('특별법 구역인데 룰이 없으면 숫자를 내지 않는다', () => {
  const r = buildReview({ ...JAGOK, zones: '택지개발지구' });
  assert.equal(item(r, 'bcr').status, STATUS.PENDING);
  assert.equal(item(r, 'bcr').value, null);
  assert.equal(item(r, 'maxArea').value, null);
});

test('GB 취락지구에서 용도를 모르면 경우별 표를 주고 확정하지 않는다', () => {
  const r = buildReview({ ...JAGOK, use: '' });
  assert.equal(item(r, 'bcr').status, STATUS.NEED_INPUT);
  assert.ok(item(r, 'bcr').branches.length >= 3);
});

test('GB 취락지구에서 자격을 모르면 확정하지 않는다', () => {
  const r = buildReview({ ...JAGOK, qualification: '' });
  assert.equal(item(r, 'bcr').status, STATUS.NEED_INPUT);
});

test('서울 일반지역: 조례와 법정상한 중 작은 값', () => {
  const r = buildReview({ area: 200, sido: '서울특별시', zoning: '제2종일반주거지역', roadContact: 3 });
  assert.equal(r.ratios.bcr, 60);
  assert.equal(r.ratios.far, 200);
  assert.equal(item(r, 'maxArea').value, '건축면적 120㎡ · 연면적 400㎡');
  assert.equal(item(r, 'sunlight').value, '적용 대상');
});

test('조례를 모르는 지자체는 법정상한으로 대신 계산하지 않는다', () => {
  const r = buildReview({ area: 200, sido: '경기도', zoning: '제2종일반주거지역' });
  assert.equal(item(r, 'bcr').status, STATUS.PENDING);
  assert.equal(item(r, 'bcr').value, null);
});

test('시·도를 모르면 입력을 요청한다', () => {
  const r = buildReview({ area: 200, zoning: '제2종일반주거지역' });
  assert.equal(item(r, 'bcr').status, STATUS.NEED_INPUT);
});

test('서울 상업지역은 위치별로 갈려 기준표에 없으므로 보류', () => {
  const r = buildReview({ area: 200, sido: '서울특별시', zoning: '일반상업지역' });
  assert.equal(item(r, 'bcr').status, STATUS.PENDING);
});

test('접도 2m 미만이면 건축 불가', () => {
  const r = buildReview({ ...JAGOK, roadContact: 1.5 });
  assert.equal(item(r, 'road').status, STATUS.BLOCKED);
});

test('연면적 2,000㎡ 이상은 6m 도로 4m 접도가 필요', () => {
  const big = { area: 1000, sido: '서울특별시', zoning: '준주거지역', roadContact: 5 };
  assert.equal(item(buildReview(big), 'road').status, STATUS.NEED_INPUT);
  assert.equal(item(buildReview({ ...big, roadWidth: 4 }), 'road').status, STATUS.BLOCKED);
  assert.equal(item(buildReview({ ...big, roadWidth: 8 }), 'road').status, STATUS.UNVERIFIED);
});

test('도로 너비 4m 미만이면 건축선 후퇴를 알린다', () => {
  const r = buildReview({ ...JAGOK, roadWidth: 3 });
  assert.equal(item(r, 'setback').value, '건축선 후퇴 필요');
});

test('아무것도 모르면 확정 항목이 하나도 없다', () => {
  const s = summarize(buildReview({}));
  assert.equal(s[STATUS.CONFIRMED], 0);
  assert.equal(s[STATUS.UNVERIFIED], 0);
});

/* --- 대화 --- */

test('질문 의도를 알아듣는다', () => {
  assert.equal(findIntent('건폐율 이거 뭐야?'), 'what');
  assert.equal(findIntent('이게 맞아??'), 'verify');
  assert.equal(findIntent('이거 맞는 거 아니야?'), 'verify');
  assert.equal(findIntent('이거 틀렸어'), 'dispute');
  assert.equal(findIntent('왜 60%야?'), 'why');
  assert.equal(findIntent('어디서 나온 숫자야?'), 'why');
  assert.equal(findIntent('어떻게 확인해?'), 'howto');
  assert.equal(findIntent('남은 거 정리해줘'), 'summary');
});

test('긴 키워드를 먼저 본다 — "건축면적"은 대지면적이 아니다', () => {
  const r = buildReview(JAGOK);
  assert.equal(findItem(r, '건축면적이 왜 이래').id, 'maxArea');
  assert.equal(findItem(r, '대지면적 맞아?').id, 'area');
});

test('항목을 말하지 않으면 방금 얘기한 항목으로 이어간다', () => {
  const r = buildReview(JAGOK);
  const first = answer(r, '건폐율 뭐야?');
  assert.equal(first.focusId, 'bcr');
  const second = answer(r, '이게 맞아?', { focusId: first.focusId });
  assert.equal(second.focusId, 'bcr');
  assert.match(second.text, /원문과 대조하지 않았어요/);
});

test('"이게 맞아?" 에 미검수 값을 맞다고 하지 않는다', () => {
  const r = buildReview(JAGOK);
  const a = answer(r, '건폐율 60% 이게 맞아?');
  assert.doesNotMatch(a.text, /✅/);
  // 특례가 적용됐으면 특례 조문을 먼저 보라고 한다
  assert.match(a.text, /원문에서 볼 조문:\n• 개발제한구역/);
});

test('이의를 기록하고 정리에 보여준다', () => {
  const r = buildReview(JAGOK);
  const disputes = new Set();
  answer(r, '용적률 틀렸어', { disputes });
  assert.ok(disputes.has('far'));
  assert.match(answer(r, '남은 일 정리', { disputes }).text, /이의 표시: 용적률/);
});

test('무슨 항목인지 모르면 되묻는다', () => {
  const r = buildReview(JAGOK);
  const a = answer(r, '안녕');
  assert.equal(a.focusId, null);
  assert.match(a.text, /어느 항목/);
});
