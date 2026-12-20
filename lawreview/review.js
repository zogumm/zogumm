/**
 * 법규검토서 엔진.
 *
 * 대지 정보를 받아 checklist.js 의 항목마다 { 값, 상태, 근거, 이유 } 를 채운다.
 *
 * 원칙
 *  1. 모르면 숫자를 내지 않는다. 기준이 없으면 '보류'로 세운다.
 *     특히 특별법 구역에서 용도지역 기준으로 조용히 되돌아가지 않는다.
 *  2. 모든 값은 근거를 달고 나온다.
 *  3. 검수 안 된 기준으로 계산한 값은 '미검수'로 표시한다.
 *
 * 순수 함수만 담는다. 브라우저와 Node 양쪽에서 그대로 돈다.
 */

import { ITEMS } from './checklist.js';
import {
  NATIONAL_LIMITS, LOCAL_ORDINANCES, SPECIAL_ZONES, SPECIAL_RULES,
} from './standards.js';

export const STATUS = {
  CONFIRMED: '확정', // 검수된 기준으로 계산
  UNVERIFIED: '미검수', // 원문 대조 전 기준으로 계산
  INPUT: '입력값', // 사용자가 넣은 값. 서류로 확인 필요
  NEED_INPUT: '입력필요', // 정보가 더 있어야 판단 가능
  PENDING: '보류', // 기준 미확보. 숫자를 내지 않음
  BLOCKED: '불가', // 건축 자체가 막힘
};

/** 나쁜 순서. 여러 상태를 합칠 때 가장 나쁜 것을 따른다 */
const SEVERITY = [
  STATUS.CONFIRMED, STATUS.INPUT, STATUS.UNVERIFIED, STATUS.NEED_INPUT, STATUS.PENDING, STATUS.BLOCKED,
];
const worst = (...ss) => ss.reduce((a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a));
const fromStandard = (s) => (s === '검수완료' ? STATUS.CONFIRMED : STATUS.UNVERIFIED);
const round2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

/** 입력 정리. 빈 문자열은 '모름'(null)으로 */
export function normalizeSite(raw = {}) {
  const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map((s) => s.trim()).filter(Boolean);
  const text = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
  return {
    address: text(raw.address),
    area: num(raw.area),
    sido: text(raw.sido),
    zoning: text(raw.zoning),
    zones: list(raw.zones),
    use: text(raw.use),
    qualification: text(raw.qualification),
    roadContact: num(raw.roadContact),
    roadWidth: num(raw.roadWidth),
  };
}

/* ------------------------------------------------------------------ *
 * 건폐율·용적률 — 검토서의 심장
 * ------------------------------------------------------------------ */

function gfaOf(area, t) {
  if (area == null) return 0;
  const byFar = t.far != null ? (area * t.far) / 100 : Infinity;
  return Math.min(byFar, t.gfaCap ?? Infinity);
}

/**
 * 건폐율·용적률을 정한다. 반환값은 항목 2개가 공유한다.
 * { status, bcr, far, floors, gfaCap, basis[], reason, notes[], branches?, rule? }
 */
export function resolveRatios(site) {
  const special = site.zones.filter((z) => z in SPECIAL_ZONES);

  /* --- 특별법 트랙 --- */
  if (special.length > 0) {
    const basis = [`특별법 구역 감지: ${special.join(', ')} → 용도지역 기준을 그대로 쓰지 않음`];
    const rule = SPECIAL_RULES.find((r) => r.when.every((z) => site.zones.includes(z)));

    if (!rule) {
      return {
        status: STATUS.PENDING,
        basis,
        reason:
          '특별법 구역인데 맞는 특례 기준이 아직 없어요. 용도지역 기준으로 대신 계산하면 틀린 숫자가 나올 수 있어서 비워 뒀어요.',
        notes: special.map((z) => `확인할 법령: ${SPECIAL_ZONES[z]}`),
      };
    }

    basis.push(`${rule.name} 특례: ${rule.source}`);
    const notes = [...rule.openQuestions];

    if (!site.use) {
      return {
        status: STATUS.NEED_INPUT,
        basis,
        rule,
        reason: '이 구역은 계획 용도(주택/근생 등)에 따라 기준이 달라요. 용도를 알려주면 확정할게요.',
        branches: rule.tracks,
        notes,
      };
    }

    const forUse = rule.tracks.filter((t) => t.use === site.use);
    if (forUse.length === 0) {
      return {
        status: STATUS.PENDING,
        basis,
        rule,
        reason: `"${site.use}" 용도는 이 특례 기준표에 없어요. 허용되는 용도인지부터 확인이 필요해요.`,
        notes,
      };
    }

    const candidates = site.qualification ? forUse.filter((t) => t.qualification === site.qualification) : [];
    if (candidates.length === 0) {
      return {
        status: STATUS.NEED_INPUT,
        basis,
        rule,
        reason: site.qualification
          ? `"${site.qualification}" 자격으로는 "${site.use}" 기준이 없어요. 자격을 다시 확인해 주세요.`
          : '건축주 자격(지정당시거주자 / 5년이상거주 / 토지요건만)에 따라 연면적 상한이 달라요.',
        branches: forUse,
        notes,
      };
    }

    // 목적은 "최대 규모"이므로 자격이 되는 트랙 중 가장 크게 지을 수 있는 것을 고른다
    const t = candidates.reduce((a, b) => (gfaOf(site.area, b) > gfaOf(site.area, a) ? b : a));
    if (t.note) notes.unshift(t.note);
    basis.push(`적용 트랙: ${t.use} · ${t.qualification}`);
    return {
      status: fromStandard(rule.status),
      bcr: t.bcr,
      far: t.far,
      floors: t.floors,
      gfaCap: t.gfaCap,
      basis,
      rule,
      reason:
        `특별법 구역이라 용도지역(${site.zoning ?? '미입력'}) 기준 대신 ${rule.name} 특례를 적용했어요. ` +
        '특례는 완화 방향이라 조례값으로 더 낮추지 않아요.',
      notes,
    };
  }

  /* --- 국토계획법 + 조례 트랙 --- */
  if (!site.zoning) {
    return { status: STATUS.NEED_INPUT, basis: [], reason: '용도지역을 알려줘야 계산할 수 있어요.', notes: [] };
  }
  const national = NATIONAL_LIMITS.values[site.zoning];
  if (!national) {
    return {
      status: STATUS.PENDING, basis: [], notes: [],
      reason: `"${site.zoning}" 은 기준표에 없는 용도지역이에요. 이름을 확인해 주세요.`,
    };
  }
  const nationalBasis = `${NATIONAL_LIMITS.source}: ${site.zoning} 건폐율 ${national.bcr}% · 용적률 ${national.far}% 이하`;

  if (!site.sido) {
    return {
      status: STATUS.NEED_INPUT, basis: [nationalBasis], notes: [],
      reason: '실제 기준은 시·도 조례가 정해요. 어느 시·도인지 알려주세요.',
    };
  }
  const ordinance = LOCAL_ORDINANCES[site.sido];
  const local = ordinance?.values[site.zoning];
  if (!local) {
    return {
      status: STATUS.PENDING,
      basis: [nationalBasis],
      reason:
        `${site.sido} 조례의 ${site.zoning} 값을 아직 확보하지 못했어요. 법정상한을 그대로 쓰면 실제보다 크게 나올 수 있어서 비워 뒀어요.`,
      notes: [`참고: 법정상한은 건폐율 ${national.bcr}% · 용적률 ${national.far}%`],
    };
  }

  // 조례는 법정상한 안에서 더 엄하게만 정할 수 있다 → 작은 값
  const bcr = Math.min(local.bcr, national.bcr);
  const far = Math.min(local.far, national.far);
  return {
    status: worst(fromStandard(NATIONAL_LIMITS.status), fromStandard(ordinance.status)),
    bcr,
    far,
    basis: [nationalBasis, `${ordinance.source}: 건폐율 ${local.bcr}% · 용적률 ${local.far}%`],
    reason: `법정상한과 ${site.sido} 조례 중 더 엄한 값을 적용했어요. 조례는 법정상한보다 높게 정할 수 없어요.`,
    notes: ['지구단위계획구역이면 결정조서 값이 우선해요 — 토지이용계획확인원에서 확인하세요'],
  };
}

/* ------------------------------------------------------------------ *
 * 항목별 판정
 * ------------------------------------------------------------------ */

function judgeRoad(site, gfa) {
  const laws = ['건축법 제44조'];
  if (site.roadContact == null) {
    return { status: STATUS.NEED_INPUT, value: null, basis: laws,
      reason: '도로에 접한 길이를 알려주세요. 2m 미만이면 지을 수 없어요.' };
  }
  if (site.roadContact < 2) {
    return { status: STATUS.BLOCKED, value: `접도 ${site.roadContact}m`, basis: laws,
      reason: '도로에 2m 이상 접해야 건축할 수 있어요. 맹지일 수 있으니 진입로 확보 방법을 확인해야 해요.' };
  }
  if (gfa != null && gfa >= 2000) {
    laws.push('건축법 시행령 제28조제2항');
    if (site.roadWidth == null) {
      return { status: STATUS.NEED_INPUT, value: `접도 ${site.roadContact}m`, basis: laws,
        reason: '연면적 2,000㎡ 이상이면 너비 6m 이상 도로에 4m 이상 접해야 해요. 도로 너비를 알려주세요.' };
    }
    if (site.roadWidth < 6 || site.roadContact < 4) {
      return { status: STATUS.BLOCKED, value: `도로 ${site.roadWidth}m · 접도 ${site.roadContact}m`, basis: laws,
        reason: '연면적 2,000㎡ 이상 기준(너비 6m 도로에 4m 접도)에 못 미쳐요. 규모를 줄이거나 도로 조건을 확인하세요.' };
    }
  }
  const w = site.roadWidth != null ? `도로 ${site.roadWidth}m · ` : '';
  return { status: STATUS.UNVERIFIED, value: `${w}접도 ${site.roadContact}m — 충족`, basis: laws,
    reason: '2m 이상 도로에 접해 있어요. 그 도로가 건축법상 도로인지는 지적도·도로대장으로 확인해야 해요.' };
}

function judgeHeight(ratios) {
  if (ratios.floors != null) {
    return { status: ratios.status, value: `${ratios.floors}층 이하`, basis: [ratios.rule.source],
      reason: `${ratios.rule.name} 특례의 층수 기준이에요.` };
  }
  return { status: STATUS.PENDING, value: null, basis: [],
    reason: '일반 지역은 높이를 직접 정한 숫자가 없고, 지구단위계획·고도지구·일조 기준으로 정해져요. 해당 계획이 있는지 확인이 필요해요.' };
}

function judgeSunlight(site) {
  const laws = ['건축법 제61조', '건축법 시행령 제86조'];
  if (!site.zoning) return { status: STATUS.NEED_INPUT, value: null, basis: laws, reason: '용도지역을 알아야 적용 여부를 알 수 있어요.' };
  if (/전용주거|일반주거/.test(site.zoning)) {
    return { status: STATUS.PENDING, value: '적용 대상', basis: laws,
      reason: '전용·일반주거지역이라 정북 방향 높이제한이 적용돼요. 대지 모양과 방향이 있어야 계산할 수 있어서 도면 검토가 필요해요.' };
  }
  return { status: STATUS.UNVERIFIED, value: '원칙적으로 해당 없음', basis: laws,
    reason: '정북 방향 일조 높이제한은 전용·일반주거지역에 적용돼요. 다만 같은 대지 안 공동주택 간 거리 등 다른 일조 기준은 따로 봐야 해요.' };
}

function judgeSetback(site) {
  const laws = ['건축법 제46조', '건축법 제58조'];
  if (site.roadWidth != null && site.roadWidth < 4) {
    return { status: STATUS.UNVERIFIED, value: '건축선 후퇴 필요',
      basis: laws,
      reason: `도로 너비가 ${site.roadWidth}m로 4m에 못 미쳐요. 원칙적으로 도로 중심선에서 2m 물러난 선이 건축선이 되고, 그 부분은 대지면적에서도 빠져요.` };
  }
  return { status: STATUS.PENDING, value: null, basis: laws,
    reason: '띄어야 할 거리는 용도·지역별로 조례가 정해요. 해당 조례 기준을 아직 확보하지 못했어요.' };
}

function judgePermittedUse(site, ratios) {
  if (ratios.rule && site.use) {
    const hit = ratios.rule.tracks.some((t) => t.use === site.use);
    return {
      status: hit ? fromStandard(ratios.rule.status) : STATUS.PENDING,
      value: hit ? `${site.use} — 특례 기준표에 있음` : `${site.use} — 기준표에 없음`,
      basis: [ratios.rule.source],
      reason: hit
        ? '특례 기준표에 이 용도의 트랙이 있어요. 다만 세부 업종 제한이 있을 수 있어요.'
        : '특례 기준표에 이 용도가 없어요. 허용되는지 법령 원문 확인이 필요해요.',
    };
  }
  return {
    status: site.use ? STATUS.PENDING : STATUS.NEED_INPUT,
    value: site.use ? `${site.use} — 허용 여부 확인 필요` : null,
    basis: ['국토의 계획 및 이용에 관한 법률 시행령 별표2~22'],
    reason: site.use
      ? '용도지역별 허용 용도 목록(별표)을 아직 확보하지 못했어요.'
      : '무엇을 지을지(주택, 근생 등) 알려주세요.',
  };
}

/* ------------------------------------------------------------------ *
 * 진입점
 * ------------------------------------------------------------------ */

/**
 * @param {object} raw 대지 정보 (address, area, sido, zoning, zones, use, qualification, roadContact, roadWidth)
 * @returns {{ site, ratios, items: object[] }}
 */
export function buildReview(raw) {
  const site = normalizeSite(raw);
  const ratios = resolveRatios(site);

  const buildingArea = ratios.bcr != null && site.area != null ? round2((site.area * ratios.bcr) / 100) : null;
  const farGfa = ratios.far != null && site.area != null ? round2((site.area * ratios.far) / 100) : null;
  const gfa = ratios.gfaCap != null && (farGfa == null || ratios.gfaCap < farGfa) ? ratios.gfaCap : farGfa;
  const gfaBy = gfa == null ? null : gfa === ratios.gfaCap && gfa !== farGfa ? '연면적 상한' : '용적률';

  // 특례가 적용되면 "원문에서 볼 조문"도 특례 조문이 먼저다
  const ratioItem = (value, id) => ({
    status: ratios.status, value, basis: ratios.basis, reason: ratios.reason,
    notes: ratios.notes, branches: ratios.branches,
    ...(ratios.rule && { laws: [ratios.rule.source, ...ITEMS.find((d) => d.id === id).laws] }),
  });

  const judged = {
    location: site.address
      ? { status: STATUS.INPUT, value: site.address, basis: [], reason: '입력한 주소예요.' }
      : { status: STATUS.NEED_INPUT, value: null, basis: [], reason: '주소(지번)를 알려주세요.' },

    area: site.area != null
      ? { status: STATUS.INPUT, value: `${site.area}㎡`, basis: [], reason: '입력한 면적이에요. 모든 계산의 출발점이라 토지대장과 꼭 대조하세요.' }
      : { status: STATUS.NEED_INPUT, value: null, basis: [], reason: '대지면적을 알려주세요.' },

    zoning: site.zoning
      ? {
        status: STATUS.INPUT,
        value: [site.zoning, ...site.zones].join(' · '),
        basis: [],
        reason: '입력한 지역·지구·구역이에요. 하나라도 빠지면 결과가 통째로 틀릴 수 있어요.',
        notes: site.zones.filter((z) => z in SPECIAL_ZONES).map((z) => `${z}: 특별법(${SPECIAL_ZONES[z]}) 적용 구역`),
      }
      : { status: STATUS.NEED_INPUT, value: null, basis: [], reason: '용도지역을 알려주세요.' },

    road: judgeRoad(site, gfa),
    permittedUse: judgePermittedUse(site, ratios),
    bcr: ratioItem(ratios.bcr != null ? `${ratios.bcr}%` : null, 'bcr'),
    far: ratioItem(ratios.far != null ? `${ratios.far}%` : null, 'far'),

    maxArea: buildingArea != null
      ? {
        status: worst(ratios.status, site.area != null ? STATUS.INPUT : STATUS.NEED_INPUT),
        value: `건축면적 ${buildingArea}㎡ · 연면적 ${gfa ?? '—'}㎡`,
        basis: [`${site.area}㎡ × 건폐율 ${ratios.bcr}% = ${buildingArea}㎡`,
          farGfa != null ? `${site.area}㎡ × 용적률 ${ratios.far}% = ${farGfa}㎡` : null,
          ratios.gfaCap != null ? `연면적 상한 ${ratios.gfaCap}㎡` : null].filter(Boolean),
        reason: gfaBy === '연면적 상한'
          ? '용적률로는 더 지을 수 있지만, 특례의 연면적 상한이 먼저 걸려요.'
          : '건폐율·용적률을 대지면적에 곱한 값이에요.',
        notes: ratios.notes,
      }
      : {
        status: ratios.bcr == null ? ratios.status : STATUS.NEED_INPUT,
        value: null, basis: [],
        reason: ratios.bcr == null ? '건폐율·용적률이 정해져야 계산할 수 있어요.' : '대지면적을 알려주세요.',
      },

    height: judgeHeight(ratios),
    sunlight: judgeSunlight(site),
    setback: judgeSetback(site),
    landscape: { status: STATUS.PENDING, value: null, basis: ['건축법 제42조'],
      reason: '조경 면적 비율은 시·도 건축 조례가 정해요. 해당 조례 기준을 아직 확보하지 못했어요.' },
    parking: { status: STATUS.PENDING, value: null, basis: ['주차장법 시행령 별표1'],
      reason: '용도별 주차 기준은 조례가 정해요. 기준을 아직 확보하지 못했어요. 연면적이 정해지면 계산할 수 있어요.' },
  };

  const items = ITEMS.map((def) => ({ ...def, notes: [], ...judged[def.id] }));
  return { site, ratios, items };
}

/** 상태별 개수 */
export function summarize(review) {
  const counts = Object.fromEntries(Object.values(STATUS).map((s) => [s, 0]));
  for (const it of review.items) counts[it.status] += 1;
  return counts;
}
