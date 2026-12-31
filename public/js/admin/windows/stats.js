// =============================================================================
//  Win98 Admin Module: Statistiky registrací (grafy, vlastní filtry)
// =============================================================================

import {
  adminState,
  apiFetch,
  api,
  escapeHtml,
  showActionToast
} from '../core/index.js';

// null = ještě nevybráno → statistiky se otevřou nad ⭐ aktuálním ročníkem; 'all' je výslovná volba všech databází.
let statsFormId = null;
let customStatsDebounceTimer = null;

export async function loadStats(isManual = false) {
  try {
    const groupBy = document.getElementById('customStatsGroupBy')?.value || '';
    const ageMin = document.getElementById('customStatsAgeMin')?.value || '';
    const ageMax = document.getElementById('customStatsAgeMax')?.value || '';
    const gender = document.getElementById('customStatsGender')?.value || '';
    const search = document.getElementById('customStatsSearch')?.value || '';

    const params = new URLSearchParams();
    const formId = statsFormId ?? adminState.currentEditionFormId;
    if (formId && formId !== 'all') params.set('formId', formId);
    if (groupBy) params.set('groupBy', groupBy);
    if (ageMin) params.set('ageMin', ageMin);
    if (ageMax) params.set('ageMax', ageMax);
    if (gender) params.set('gender', gender);
    if (search) params.set('q', search);

    const res = await apiFetch(`/api/admin/stats?${params.toString()}`);
    if (!res.ok) {
      if (res.status === 403) throw new Error('Nemáte oprávnění k prohlížení statistik.');
      const err = await res.json();
      throw new Error(err.error || 'Chyba při načítání statistik.');
    }

    const data = await res.json();
    if (isManual) showActionToast('Statistiky aktualizovány');

    renderStatsUI(data);
  } catch (err) {
    console.error('loadStats error:', err);
    showActionToast('Chyba statistik: ' + err.message, 'error');
  }
}

/** Částka v Kč; „—“, když ji uživatel nesmí vidět (server vrací null). */
export const formatCzk = (amount) => (amount == null ? '—' : `${Number(amount).toLocaleString('cs-CZ')} Kč`);

function renderBarListHtml(items, emptyMsg = 'Žádná data k zobrazení', teal = false) {
  if (!items || !items.length) {
    return `<div style="color: #666; font-size: 11px; padding: 6px; text-align: center;">${emptyMsg}</div>`;
  }
  return items.map((it) => `
    <div class="stats-bar-row">
      <div class="stats-bar-label" title="${escapeHtml(it.label)}">${escapeHtml(it.label)}</div>
      <div class="stats-bar-track">
        <div class="stats-bar-fill ${teal ? 'teal' : ''}" style="width: ${Math.min(100, Math.max(0, it.pct))}%;"></div>
      </div>
      <div class="stats-bar-val">${it.count} (${it.pct} %)</div>
    </div>
  `).join('');
}

function setChartContent(id, items, emptyMsg = 'Žádná data pro zobrazení', teal = false, maxItems = 0) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!items) {
    el.innerHTML = `<div style="color: #666; font-size: 11px; padding: 6px; text-align: center;">Sloupec nepovolen nebo žádná data</div>`;
    return;
  }
  const slice = maxItems ? items.slice(0, maxItems) : items;
  el.innerHTML = renderBarListHtml(slice, emptyMsg, teal);
}

export function initStatsSubTabs() {
  document.querySelectorAll('#statsSubTabs .win-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#statsSubTabs .win-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const targetId = tab.dataset.statstab;
      document.querySelectorAll('.stats-subtab-panel').forEach((p) => (p.style.display = 'none'));
      const targetPanel = document.getElementById(targetId);
      if (targetPanel) targetPanel.style.display = 'block';
    });
  });
}

function renderStatsUI(data) {
  const { formId, forms, stats } = data;

  // 1. Aktualizace selectu formulářů
  const formSel = document.getElementById('statsFormSelect');
  if (formSel && forms && forms.length) {
    const curVal = String(formId || 'all');
    formSel.innerHTML = `
      <option value="all" ${curVal === 'all' ? 'selected' : ''}>📁 Všechny databáze dohromady</option>
      ${forms.map((f) => `<option value="${f.id}" ${curVal === String(f.id) ? 'selected' : ''}>${f.is_active ? '🟢' : '⚪'} #${f.id}: ${escapeHtml(f.title)}</option>`).join('')}
    `;
  }

  // 2. PODZÁLOŽKA 1: PŘEHLED & FINANCE
  const totalEl = document.getElementById('kpiTotalCount');
  if (totalEl) totalEl.textContent = Number(stats.totalCount || 0).toLocaleString('cs-CZ');

  const expEl = document.getElementById('kpiExpectedFinance');
  if (expEl) expEl.textContent = formatCzk(stats.mc_finance?.totalExpected);

  const paidEl = document.getElementById('kpiPaidFinance');
  const paidSubEl = document.getElementById('kpiPaidSub');
  if (paidEl) paidEl.textContent = formatCzk(stats.mc_finance?.totalPaid);
  if (paidSubEl && stats.mc_finance?.totalPaid != null && stats.mc_finance.totalExpected > 0) {
    paidSubEl.textContent = `${Math.round((stats.mc_finance.totalPaid / stats.mc_finance.totalExpected) * 100)} % uhrazeno`;
  }

  const pendEl = document.getElementById('kpiPendingFinance');
  if (pendEl) pendEl.textContent = formatCzk(stats.mc_finance?.totalPending);

  const hallEl = document.getElementById('kpiHallDonations');
  const hallSubEl = document.getElementById('kpiHallDonationsSub');
  if (hallEl) hallEl.textContent = formatCzk(stats.mc_finance?.hallDonationsTotal);
  if (hallSubEl && stats.mc_finance?.hallDonorsCount != null) hallSubEl.textContent = `${stats.mc_finance.hallDonorsCount} štědrých dárců`;

  // Fallbacky pro staré KPI elementy
  const avgAgeEl = document.getElementById('kpiAvgAge');
  if (avgAgeEl && stats.ageStats?.avg !== null) avgAgeEl.textContent = `${stats.ageStats.avg} let`;
  const topCityEl = document.getElementById('kpiTopCity');
  if (topCityEl && stats.cities?.length) topCityEl.textContent = stats.cities[0].label;

  // Grafy Přehled & Finance
  setChartContent('chartStatsPaymentStatus', stats.mc_finance?.paymentStatuses, 'Žádná data plateb', true);
  setChartContent('chartStatsGroups', stats.mc_overview?.groups, 'Žádná data skupin');
  setChartContent('chartStatsAssociations', stats.mc_overview?.associations, 'Žádná data sdružení CASD', true);
  setChartContent('chartStatsAge', stats.ageStats?.brackets, 'Žádná data o věku');
  setChartContent('chartStatsTeamDiscounts', stats.mc_finance?.teamDiscounts, 'Žádné týmové slevy', true);
  setChartContent('chartStatsCongregations', stats.mc_overview?.congregations, 'Žádné sbory CASD');

  // 3. PODZÁLOŽKA 2: KUCHYNĚ & STRAVA
  setChartContent('chartStatsLunchFri', stats.mc_catering?.lunchFriday, 'Žádná volba pátečního oběda', true);
  setChartContent('chartStatsLunchSun', stats.mc_catering?.lunchSunday, 'Žádná volba nedělního oběda');
  setChartContent('chartStatsDiet', stats.mc_catering?.diet || stats.diet, 'Žádné diety', true);
  setChartContent('chartStatsSobotarMeals', stats.mc_catering?.sobotarMeals, 'Žádní sobotáři se stravou');
  setChartContent('chartStatsAllergies', stats.mc_catering?.allergies, 'Žádné nahlášené alergie ani dietní omezení', true);

  // 4. PODZÁLOŽKA 3: UBYTOVÁNÍ & POKOJE
  setChartContent('chartStatsHouses', stats.mc_accommodation?.houses, 'Žádná data ubytování', true);
  setChartContent('chartStatsBeds', stats.mc_accommodation?.bedCounts, 'Žádné vybrané pokoje/postele');

  // 5. PODZÁLOŽKA 4: WORKSHOPY (BLOKY 1–9)
  setChartContent('chartStatsWsGroups', stats.mc_workshops?.group, 'Žádná data ke skupinám workshopů', true);
  setChartContent('chartStatsStaySat', stats.mc_workshops?.staySaturdayAfternoon, 'Žádná data k pobytu v sobotu odpoledne');
  for (let b = 1; b <= 9; b++) {
    const items = stats.mc_workshops?.blocks?.[`blok${b}`];
    setChartContent(`chartStatsBlok${b}`, items, `Žádná data pro Blok ${b}`, b % 2 === 1);
  }

  // 6. PODZÁLOŽKA 5: TRIČKA & MERCH
  setChartContent('chartStatsTshirtWanted', stats.mc_merch?.wanted, 'Žádná data');
  setChartContent('chartStatsTshirtColors', stats.mc_merch?.colors, 'Žádná data', true);
  setChartContent('chartStatsTshirtSizes', stats.mc_merch?.sizes, 'Žádná data');

  // Matice triček pro dodavatele (Velikost × Barva)
  const tbodyMatrix = document.getElementById('tbodyMerchMatrix');
  if (tbodyMatrix) {
    if (!stats.mc_merch || !stats.mc_merch.matrix || !stats.mc_merch.matrix.length) {
      tbodyMatrix.innerHTML = '<tr><td colspan="4" style="padding: 10px; color: #666; text-align: center;">Žádná data o objednaných tričkách nebo sloupec nepovolen.</td></tr>';
    } else {
      let totGreen = 0;
      let totWhite = 0;
      let totAll = 0;
      const rowsHtml = stats.mc_merch.matrix.map((r) => {
        totGreen += r.green;
        totWhite += r.white;
        totAll += r.total;
        return `
          <tr>
            <td style="text-align: left; font-weight: bold; padding: 4px 8px;">${escapeHtml(r.size)}</td>
            <td style="background: #f0fff0; color: #006000; font-weight: bold;">${r.green} ks</td>
            <td style="background: #fafafa; color: #333; font-weight: bold;">${r.white} ks</td>
            <td style="background: #ffffd0; font-weight: bold; color: #000080;">${r.total} ks</td>
          </tr>
        `;
      }).join('');

      tbodyMatrix.innerHTML = `
        ${rowsHtml}
        <tr style="border-top: 2px solid #808080;">
          <td style="text-align: left; font-weight: bold; background: #e0e0e0; padding: 5px 8px;">CELKEM</td>
          <td style="background: #d4ebd4; font-weight: bold; color: #006000;">${totGreen} ks</td>
          <td style="background: #e8e8e8; font-weight: bold; color: #333;">${totWhite} ks</td>
          <td style="background: #ffffb0; font-weight: bold; font-size: 13px; color: #000080;">${totAll} ks</td>
        </tr>
      `;
    }
  }

  // 7. PODZÁLOŽKA 6: DOBROVOLNÍCI & POMOC
  setChartContent('chartStatsVolunteerAreas', stats.mc_volunteers?.areas, 'Žádné vybrané oblasti pomoci', true);
  setChartContent('chartStatsSmallGroups', stats.mc_volunteers?.smallGroupPref, 'Žádná data ke skupinkám');
  setChartContent('chartStatsSponsors', stats.mc_volunteers?.sponsorSupport, 'Žádní sponzoři', true);
  setChartContent('chartStatsTranslation', stats.mc_volunteers?.translation, 'Žádné požadavky na překlad');

  // 8. PODZÁLOŽKA 7: VLASTNÍ ANALÝZA & GRAF
  const customGroupSelect = document.getElementById('customStatsGroupBy');
  if (customGroupSelect && stats.availableColumns) {
    const currentSel = customGroupSelect.value || stats.custom?.groupBy;
    customGroupSelect.innerHTML = stats.availableColumns.map((col) => `
      <option value="${col.key}" ${col.key === currentSel ? 'selected' : ''}>${escapeHtml(col.label)}</option>
    `).join('');
  }

  // Filtr nad sloupcem bez práva server ignoruje, proto se nenabízí.
  const availableKeys = new Set((stats.availableColumns || []).map((col) => col.key));
  for (const [id, key] of [['customStatsAgeMin', 'birth_date'], ['customStatsAgeMax', 'birth_date'], ['customStatsGender', 'gender']]) {
    const field = document.getElementById(id)?.parentElement;
    if (field) field.style.display = availableKeys.has(key) ? '' : 'none';
  }

  const customResultArea = document.getElementById('customStatsResultArea');
  if (customResultArea) {
    if (!stats.custom) {
      customResultArea.innerHTML = `<div style="color: #666; font-size: 11px; padding: 10px; text-align: center;">Vyberte sloupec pro zobrazení vlastní analýzy.</div>`;
    } else {
      const c = stats.custom;
      customResultArea.innerHTML = `
        <div style="font-size: 11px; margin-bottom: 8px; color: #333; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #808080; padding-bottom: 4px;">
          <span>Výsledky pro: <b>${escapeHtml(c.groupByLabel)}</b> | Vyhovuje filtru: <b>${c.totalFiltered}</b> účastníků (z celkem ${stats.totalCount})</span>
        </div>
        ${renderBarListHtml(c.items, 'Žádný účastník nevyhovuje zadaným filtračním podmínkám.', true)}
      `;
    }
  }
}

export function onStatsFormChange() {
  const sel = document.getElementById('statsFormSelect');
  if (sel) statsFormId = sel.value;
  loadStats();
}

export function onCustomStatsFilterChange() {
  clearTimeout(customStatsDebounceTimer);
  customStatsDebounceTimer = setTimeout(() => {
    loadStats();
  }, 250);
}

export function resetCustomStatsFilters() {
  const ageMin = document.getElementById('customStatsAgeMin');
  const ageMax = document.getElementById('customStatsAgeMax');
  const gender = document.getElementById('customStatsGender');
  const search = document.getElementById('customStatsSearch');
  if (ageMin) ageMin.value = '';
  if (ageMax) ageMax.value = '';
  if (gender) gender.value = '';
  if (search) search.value = '';
  loadStats();
}

if (typeof window !== 'undefined') {
  window.loadStats = loadStats;
  window.initStatsSubTabs = initStatsSubTabs;
  window.onStatsFormChange = onStatsFormChange;
  window.onCustomStatsFilterChange = onCustomStatsFilterChange;
  window.resetCustomStatsFilters = resetCustomStatsFilters;
}
