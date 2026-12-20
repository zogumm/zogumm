/**
 * 검토서에 대해 묻고 답하기.
 *
 * "이거 뭐야? / 이게 맞아? / 왜? / 어떻게 확인해? / 이거 틀렸어" 를 알아듣는다.
 * 답은 전부 검토서에 이미 있는 내용(설명·근거·이유·상태)에서만 만든다.
 * 그래서 모르는 걸 지어내지 않는다. 나중에 AI 모델을 붙여도 이 자료를 넘겨주면 된다.
 */

import { STATUS } from './review.js';

const INTENTS = [
  // 순서가 중요하다. "맞는 거 아니야?" 는 확인 질문이라 이의보다 먼저 보고,
  // "틀렸어" 는 "맞아" 보다, "어디서 나왔어" 는 "어디서 확인해" 보다 먼저 본다
  { id: 'verify', re: /맞.*아니/ },
  { id: 'dispute', re: /틀렸|틀린|틀려|아니야|아닌데|아니잖|이상해|잘못/ },
  { id: 'verify', re: /맞아|맞나|맞는|맞음|확실|진짜|정확|검증|믿어/ },
  { id: 'why', re: /왜|어째서|근거|이유|어디서 나/ },
  { id: 'howto', re: /어떻게 확인|어디서|확인하려면|확인 방법|질의|찾아/ },
  { id: 'summary', re: /요약|전체|정리|남은|뭐가 남|뭐 해야|할 일/ },
  { id: 'what', re: /뭐야|뭔데|뭐지|뭐임|무슨|설명|뜻|의미|란\??$|이란|모르겠/ },
];

const lower = (s) => String(s ?? '').toLowerCase();

/** 질문에서 항목을 찾는다. 긴 키워드부터 봐서 "건축면적"이 "면적"에 먹히지 않게 한다 */
export function findItem(review, text) {
  const t = lower(text);
  const pairs = review.items.flatMap((it) => [it.title, ...it.keywords].map((k) => [lower(k), it]));
  pairs.sort((a, b) => b[0].length - a[0].length);
  return pairs.find(([k]) => t.includes(k))?.[1] ?? null;
}

export function findIntent(text) {
  return INTENTS.find((i) => i.re.test(text))?.id ?? null;
}

const STATUS_TALK = {
  [STATUS.CONFIRMED]: '✅ 법령 원문과 대조한 기준으로 계산한 값이에요.',
  [STATUS.UNVERIFIED]: '⚠ 계산은 맞게 했지만, 쓴 기준값을 아직 법령 원문과 대조하지 않았어요. 그래서 "맞다"고 확정할 수는 없어요.',
  [STATUS.INPUT]: '📝 입력한 값을 그대로 쓴 거예요. 제가 확인한 게 아니라서 서류와 대조가 필요해요.',
  [STATUS.NEED_INPUT]: '❓ 정보가 모자라서 아직 판단을 못 했어요.',
  [STATUS.PENDING]: '⏸ 기준을 확보하지 못해서 일부러 숫자를 비워 뒀어요. 틀린 숫자보다 빈칸이 안전해서요.',
  [STATUS.BLOCKED]: '⛔ 이 조건이면 건축 자체가 막혀요.',
};

const bullet = (xs) => xs.map((x) => `• ${x}`).join('\n');
const valueLine = (it) => `이 대지: ${it.value ?? '(값 없음)'} — ${it.status}`;

function branchTable(it) {
  if (!it.branches?.length) return '';
  const rows = it.branches.map((b) => `• ${b.use} · ${b.qualification}: 건폐율 ${b.bcr}% · 연면적 상한 ${b.gfaCap ?? '—'}㎡`);
  return `\n\n경우별로 보면:\n${rows.join('\n')}`;
}

const ANSWERS = {
  what: (it) =>
    `📘 ${it.title}\n${it.explain}\n\n${valueLine(it)}` +
    (it.reason ? `\n${it.reason}` : '') + branchTable(it),

  why: (it) => {
    const basis = it.basis?.length ? bullet(it.basis) : '(근거 없음 — 입력값이거나 아직 판단 전이에요)';
    const notes = it.notes?.length ? `\n\n함께 볼 것:\n${bullet(it.notes)}` : '';
    return `🔎 ${it.title}이(가) 이렇게 나온 이유\n${it.reason ?? ''}\n\n근거:\n${basis}${notes}`;
  },

  verify: (it) => {
    const laws = it.laws?.length ? `\n\n원문에서 볼 조문:\n${bullet(it.laws)}` : '';
    return `🧐 ${it.title} — ${it.value ?? '값 없음'}\n${STATUS_TALK[it.status]}${laws}\n\n확인 방법: ${it.verify}`;
  },

  howto: (it) => {
    const laws = it.laws?.length ? `\n\n관련 조문:\n${bullet(it.laws)}` : '';
    return `🧭 ${it.title} 확인하는 법\n${it.verify}${laws}`;
  },

  dispute: (it) =>
    `📌 ${it.title}에 "이상하다"고 표시해 뒀어요. 검토서에 재검토 항목으로 남아요.\n\n` +
    `지금 값은 ${it.value ?? '(없음)'} 이고, 근거는 이래요:\n${it.basis?.length ? bullet(it.basis) : '(근거 없음)'}\n\n` +
    '• 입력이 틀렸으면(예: 지구단위계획구역이 빠짐) 왼쪽 대지 정보를 고치면 바로 다시 계산돼요.\n' +
    '• 기준값이 틀렸으면(예: 조례가 바뀜) standards.js 의 값을 원문대로 고쳐야 해요. 대화로는 아직 못 고쳐요.',
};

function summaryAnswer(review, disputes) {
  const open = review.items.filter((it) => it.status !== STATUS.CONFIRMED);
  const by = (s) => open.filter((it) => it.status === s).map((it) => it.title);
  const parts = [
    [STATUS.BLOCKED, '⛔ 건축 불가'],
    [STATUS.NEED_INPUT, '❓ 정보 필요'],
    [STATUS.PENDING, '⏸ 기준 미확보'],
    [STATUS.UNVERIFIED, '⚠ 원문 대조 필요'],
    [STATUS.INPUT, '📝 서류 대조 필요'],
  ]
    .map(([s, label]) => [label, by(s)])
    .filter(([, xs]) => xs.length)
    .map(([label, xs]) => `${label}: ${xs.join(', ')}`);
  if (disputes.size) parts.push(`📌 이의 표시: ${[...disputes].map((id) => review.items.find((i) => i.id === id)?.title).join(', ')}`);
  return `📋 남은 일\n${parts.join('\n')}`;
}

/**
 * @param {object} review   buildReview() 결과
 * @param {string} text     질문
 * @param {object} ctx      { focusId, disputes:Set } — 대화 상태. 호출자가 들고 있는다
 * @returns {{ text:string, focusId:string|null }}
 */
export function answer(review, text, ctx = {}) {
  const disputes = ctx.disputes ?? new Set();
  const intent = findIntent(text);

  if (intent === 'summary') return { text: summaryAnswer(review, disputes), focusId: ctx.focusId ?? null };

  // 항목을 말하지 않으면 방금 이야기하던 항목으로 본다 ("이게 맞아?")
  const item = findItem(review, text) ?? review.items.find((it) => it.id === ctx.focusId) ?? null;

  if (!item) {
    return {
      text:
        '어느 항목 얘기인지 모르겠어요. 검토서에서 항목을 누르거나, "건폐율 뭐야?"처럼 항목 이름을 같이 말해 주세요.\n' +
        '"남은 일 정리해줘"라고 하면 확인이 필요한 항목을 모아 드려요.',
      focusId: null,
    };
  }

  if (intent === 'dispute') disputes.add(item.id);
  const fn = ANSWERS[intent ?? 'what'];
  return { text: fn(item), focusId: item.id };
}
