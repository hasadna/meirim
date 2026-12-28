const moment = require('moment');
const Log = require('../log');
const Config = require('../../lib/config');
const TreePermit = require('../../model/tree_permit');

const {
	REGIONAL_OFFICE,
	PERMIT_NUMBER,
	PERMIT_ISSUE_DATE,
	START_DATE,
	END_DATE,
	LAST_DATE_TO_OBJECTION,
	PLACE,
	STREET,
	GUSH,
	HELKA,
	ACTION,
	PERSON_REQUEST_NAME,
	APPROVER_NAME,
	APPROVER_TITLE,
	TOTAL_TREES,
	TREES_PER_PERMIT,
	REASON_SHORT,
	REASON_DETAILED,
	TREE_PERMIT_URL,
	SHORT_REASONS,
} = require('../../model/tree_permit_constants');

const { figureStartDate } = require('./utils');

const YEELA_BASE_URL = 'https://yeela-trees.moag.gov.il';
const YEELA_PERMIT_URL = `${YEELA_BASE_URL}/FoPublic/FoLicence`;

const MORNING = '08:00';
const EVENING = '20:00';

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

exports.YeelaTreePermit = {
	[REGIONAL_OFFICE]: null,
	[PERMIT_NUMBER]: 'מספר רישיון',
	[PERMIT_ISSUE_DATE]: 'מועד פרסום רישיון',
	[START_DATE]: 'תוקף רישיון מ-',
	[END_DATE]: 'תוקף רישיון עד',
	[LAST_DATE_TO_OBJECTION]: 'תאריך אחרון להגשת השגה',
	[PLACE]: 'ישוב',
	[STREET]: 'רחוב ומספר בית',
	[GUSH]: 'גוש',
	[HELKA]: 'חלקה',
	[ACTION]: null,
	[PERSON_REQUEST_NAME]: 'מבקש',
	[APPROVER_NAME]: 'תפקיד ושם המאשר',
	[APPROVER_TITLE]: 'תפקיד ושם המאשר',

	dateFormat: 'DD/MM/YYYY',
	urls: [Config.get('trees.yeelaUrl')],
};

const launchStealthBrowser = async () => {
	const puppeteer = require('puppeteer');
	const args = [
		'--no-sandbox',
		'--disable-setuid-sandbox',
		'--disable-blink-features=AutomationControlled',
		'--window-size=1920,1080',
	];
	const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
	if (proxy) {
		Log.info(`using proxy ${proxy}`);
		args.push(`--proxy-server=${proxy}`);
	}
	const browser = await puppeteer.launch({
		headless: true,
		protocolTimeout: 1200000,
		args: args,
	});
	return browser;
};

const parseRequestReason = (requestReason) => {
	if (!requestReason) return { short: null, detailed: null };
	const matched = SHORT_REASONS.find(r => requestReason.startsWith(r));
	if (!matched) return { short: null, detailed: requestReason.trim() };
	const rest = requestReason.slice(matched.length).replace(/^\s*-\s*/, '').trim();
	return { short: matched, detailed: rest || null };
};

const isoToPermitDate = (isoStr, hour) => {
	if (!isoStr) return null;
	const isoDate = moment(isoStr).format('YYYY-MM-DD');
	return `${isoDate}T${hour}`;
};

const fetchAllYeelaPermitsFromApi = async (page) => {
	const allResults = [];
	const pageSize = 100;
	let totalPages = 1;

	for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
		const data = await page.evaluate(async (pageNumber, pageSize) => {
			const r = await fetch('/api/Fo/FOServiceRequest/getFOGridPublicityLicenses', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					orderDetails: null,
					pageDetails: { pageNumber, pageSize },
					parameters: { zoneId: null, cityId: null, appealLastDate: null, licenseId: null, licenseStatusId: 3 },
				}),
			});
			if (!r.ok) throw new Error(`Yeela API responded with status ${r.status}`);
			return r.json();
		}, pageNumber, pageSize);

		if (!data.result || !data.pagination) throw new Error('Yeela API responded without permits');
		allResults.push(...data.result);
		totalPages = data.pagination.totalPages;
		Log.info(`Yeela API: fetched page ${pageNumber}/${totalPages} (${allResults.length}/${data.pagination.totalCount} rows)`);
	}

	return allResults;
};

// some permits have no city. use the office's area instead, e.g. 'תל אביב (ישוב)' => 'תל אביב'
const getPlace = (row) => row.cityName || (row.zoneName || '').replace(/\s*\(.*\)$/, '') || null;

const buildPermitsFromApiRows = (rows) => {
	const grouped = {};

	for (const row of rows) {
		const licenseId = String(row.licenseId);
		const treeName = row.treeName || 'לא צוין סוג העץ';
		const cutting = Number(row.unproot) || 0;
		const transplanting = Number(row.copying) || 0;
		const conservation = Number(row.conservation) || 0;

		if (!grouped[licenseId]) {
			const detail = (row.expandRows || [])[0] || {};
			const approverRaw = detail.approvedBy || '';
			const approverParts = approverRaw.split(' - ');
			const approverTitle = approverParts[0] || null;
			const approverName = approverParts[1] || null;

			const issueDate = detail.dateOLicensePublic || row.approvedDate;
			const startDate = detail.dateOfIssue
				? isoToPermitDate(detail.dateOfIssue, MORNING)
				: figureStartDate(issueDate, row.appealLastDate, MORNING, moment.ISO_8601, false);
			const { short: reasonShort, detailed: reasonDetailed } = parseRequestReason(detail.requestReason);

			grouped[licenseId] = {
				core: {
					[REGIONAL_OFFICE]: row.zoneName || null,
					[PERMIT_NUMBER]: licenseId,
					[PERMIT_ISSUE_DATE]: isoToPermitDate(issueDate, MORNING),
					[START_DATE]: startDate,
					[END_DATE]: isoToPermitDate(detail.licenseValidUntil, EVENING),
					[LAST_DATE_TO_OBJECTION]: isoToPermitDate(row.appealLastDate, EVENING),
					[PLACE]: getPlace(row),
					[STREET]: (detail.street || '').trim() || null,
					[GUSH]: detail.block ? String(detail.block) : null,
					[HELKA]: detail.parcel ? String(detail.parcel) : null,
					[PERSON_REQUEST_NAME]: detail.customerName ? detail.customerName.trim() : null,
					[APPROVER_TITLE]: approverTitle,
					[APPROVER_NAME]: approverName,
					[REASON_SHORT]: reasonShort,
					[REASON_DETAILED]: reasonDetailed,
					[TREE_PERMIT_URL]: YEELA_PERMIT_URL,
				},
				treesPerPermit: {},
				totalTrees: 0,
				hasAnyTransplanting: false,
				hasAnyCutting: false,
			};
		}

		const entry = grouped[licenseId];
		if (cutting > 0) {
			if (!entry.treesPerPermit['כריתה']) entry.treesPerPermit['כריתה'] = {};
			entry.treesPerPermit['כריתה'][treeName] = (entry.treesPerPermit['כריתה'][treeName] || 0) + cutting;
			entry.hasAnyCutting = true;
		}
		if (transplanting > 0) {
			if (!entry.treesPerPermit['העתקה']) entry.treesPerPermit['העתקה'] = {};
			entry.treesPerPermit['העתקה'][treeName] = (entry.treesPerPermit['העתקה'][treeName] || 0) + transplanting;
			entry.hasAnyTransplanting = true;
		}
		if (conservation > 0) {
			if (!entry.treesPerPermit['שימור']) entry.treesPerPermit['שימור'] = {};
			entry.treesPerPermit['שימור'][treeName] = (entry.treesPerPermit['שימור'][treeName] || 0) + conservation;
		}
		entry.totalTrees += cutting + transplanting;
	}

	return Object.values(grouped).map(entry => {
		const action = entry.hasAnyCutting ? 'כריתה' : (entry.hasAnyTransplanting ? 'העתקה' : null);
		const tp = new TreePermit({
			...entry.core,
			[ACTION]: action,
			[TOTAL_TREES]: entry.totalTrees,
		});
		tp.attributes[TREES_PER_PERMIT] = entry.treesPerPermit;
		return tp;
	});
};

const crawlYeelaTreePermit = async (url) => {
	let browser;
	try {
		browser = await launchStealthBrowser();
		const page = await browser.newPage();
		await page.evaluateOnNewDocument(() => {
			Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
			window.chrome = { runtime: {} };
		});
		await page.setUserAgent(USER_AGENT);
		await page.setExtraHTTPHeaders({ 'Accept-Language': 'he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7' });

		Log.info(`Yeela: establishing session on ${url}`);
		await page.goto(url, { waitUntil: 'networkidle2' });

		Log.info('Yeela: fetching permits from JSON API');
		const rows = await fetchAllYeelaPermitsFromApi(page);
		Log.info(`Yeela: fetched ${rows.length} total tree rows, building permits`);

		return buildPermitsFromApiRows(rows);
	} finally {
		if (browser) await browser.close();
	}
};

exports.buildPermitsFromApiRows = buildPermitsFromApiRows;
exports.crawlYeelaTreePermit = crawlYeelaTreePermit;
