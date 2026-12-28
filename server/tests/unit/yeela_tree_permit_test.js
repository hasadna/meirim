const { expect } = require('chai');
const puppeteer = require('puppeteer');
const sinon = require('sinon');

const {
	REGIONAL_OFFICE,
	PERMIT_NUMBER,
	PERMIT_ISSUE_DATE,
	START_DATE,
	LAST_DATE_TO_OBJECTION,
	PLACE,
	STREET,
	GUSH,
	HELKA,
	ACTION,
	APPROVER_NAME,
	APPROVER_TITLE,
	REASON_SHORT,
	REASON_DETAILED,
	TOTAL_TREES,
	TREES_PER_PERMIT,
} = require('../../api/model/tree_permit_constants');

const { buildPermitsFromApiRows, crawlYeelaTreePermit } = require('../../api/lib/trees/yeela_tree_permit');

const URL = 'https://yeela.test/FoPublic/FoLicence';

// the api returns a row for each kind of tree in a permit
const permitA = {
	licenseId: 1010001,
	zoneName: 'ירושלים (ישוב)',
	cityName: null,
	approvedDate: '2024-03-01T09:20:04.8485887',
	appealLastDate: '2024-03-15T09:20:04.5816952',
	expandRows: [{
		customerName: 'ישראל ישראלי ',
		requestReason: 'בנייה ופיתוח - הקמת יחידת מגורים',
		street: ' ',
		block: '30001',
		parcel: '55',
		dateOLicensePublic: '2024-03-01T09:20:04.8485887',
		dateOfIssue: null,
		licenseValidUntil: null,
		approvedBy: 'פקיד/ת יערות רשותי - רחמים כהן',
	}],
};
const permitB = {
	licenseId: 1010002,
	zoneName: 'תל אביב (אזור)',
	cityName: 'תל אביב -יפו',
	approvedDate: '2024-03-05T10:00:00',
	appealLastDate: '2024-03-19T10:00:00',
	expandRows: [{
		customerName: 'דנה לוי',
		requestReason: 'שיפוץ החצר',
		street: 'דיזנגוף 10 ',
		block: '6660',
		parcel: '12',
		dateOLicensePublic: '2024-03-05T10:00:00',
		dateOfIssue: null,
		licenseValidUntil: null,
		approvedBy: 'פקיד/ת יערות אזורי - שירה גולן',
	}],
};
const rows = [
	{ ...permitA, treeName: 'אורן ירושלים', unproot: 3, copying: 0, conservation: 1 },
	{ ...permitA, treeName: 'זית אירופי', unproot: 0, copying: 2, conservation: 0 },
	{ ...permitB, treeName: 'פיקוס השדרות', unproot: 0, copying: 4, conservation: 2 },
];

describe('Yeela tree permit crawler', function () {
	afterEach(function () {
		sinon.restore();
	});

	describe('building permits', function () {
		let first;
		let second;

		beforeEach(function () {
			const permits = buildPermitsFromApiRows(rows);
			expect(permits).to.have.lengthOf(2);
			[first, second] = permits.map(permit => permit.attributes);
		});

		it('groups the trees of a permit by action', function () {
			expect(first[PERMIT_NUMBER]).to.equal('1010001');
			expect(first[TREES_PER_PERMIT]).to.eql({
				'כריתה': { 'אורן ירושלים': 3 },
				'העתקה': { 'זית אירופי': 2 },
				'שימור': { 'אורן ירושלים': 1 },
			});
		});

		it('counts only trees that are cut or moved', function () {
			expect(first[TOTAL_TREES]).to.equal(5);
			expect(second[TOTAL_TREES]).to.equal(4);
		});

		it('is a cutting permit when any tree is cut', function () {
			expect(first[ACTION]).to.equal('כריתה');
			expect(second[ACTION]).to.equal('העתקה');
		});

		it('uses the area of the office when there is no city', function () {
			expect(first[REGIONAL_OFFICE]).to.equal('ירושלים (ישוב)');
			expect(first[PLACE]).to.equal('ירושלים');
			expect(second[PLACE]).to.equal('תל אביב -יפו');
		});

		it('reads the address, and ignores a blank street', function () {
			expect(first[STREET]).to.equal(null);
			expect(first[GUSH]).to.equal('30001');
			expect(first[HELKA]).to.equal('55');
			expect(second[STREET]).to.equal('דיזנגוף 10');
		});

		it('reads the dates', function () {
			expect(first[PERMIT_ISSUE_DATE]).to.equal('2024-03-01T08:00');
			expect(first[LAST_DATE_TO_OBJECTION]).to.equal('2024-03-15T20:00');
			expect(first[START_DATE]).to.equal('2024-03-15T08:00');
		});

		it('splits the reason and the approver', function () {
			expect(first[REASON_SHORT]).to.equal('בנייה ופיתוח');
			expect(first[REASON_DETAILED]).to.equal('הקמת יחידת מגורים');
			expect(second[REASON_SHORT]).to.equal(null);
			expect(second[REASON_DETAILED]).to.equal('שיפוץ החצר');
			expect(first[APPROVER_TITLE]).to.equal('פקיד/ת יערות רשותי');
			expect(first[APPROVER_NAME]).to.equal('רחמים כהן');
		});
	});

	describe('fetching permits', function () {
		let browser;

		beforeEach(function () {
			const page = {
				evaluateOnNewDocument: sinon.stub().resolves(),
				setUserAgent: sinon.stub().resolves(),
				setExtraHTTPHeaders: sinon.stub().resolves(),
				goto: sinon.stub().resolves(),
				evaluate: (func, ...args) => func(...args),
			};
			browser = { newPage: sinon.stub().resolves(page), close: sinon.stub().resolves() };
			sinon.stub(puppeteer, 'launch').resolves(browser);
		});

		const respondWith = (...pages) => sinon.stub(global, 'fetch').callsFake(async (url, options) => {
			const { pageNumber } = JSON.parse(options.body).pageDetails;
			return pages[pageNumber - 1];
		});

		const page = (result, totalPages) => ({
			ok: true, status: 200, json: async () => ({ result, pagination: { totalPages, totalCount: rows.length } }),
		});

		it('reads all the pages', async function () {
			// the second permit's page also has a tree of the first permit
			respondWith(page([rows[0]], 2), page([rows[1], rows[2]], 2));

			const permits = await crawlYeelaTreePermit(URL);

			expect(global.fetch.callCount).to.equal(2);
			expect(permits.map(permit => permit.attributes[PERMIT_NUMBER])).to.eql(['1010001', '1010002']);
			expect(permits[0].attributes[TOTAL_TREES]).to.equal(5);
			expect(browser.close.calledOnce).to.equal(true);
		});

		it('fails when the site refuses a page, instead of saving some of the permits', async function () {
			respondWith(page([rows[0]], 2), { ok: false, status: 403, json: async () => ({}) });

			const error = await crawlYeelaTreePermit(URL).then(() => null, err => err);

			expect(error.message).to.equal('Yeela API responded with status 403');
			expect(browser.close.calledOnce).to.equal(true);
		});

		it('fails when the response has no permits in it', async function () {
			respondWith({ ok: true, status: 200, json: async () => ({ error: 'maintenance' }) });

			const error = await crawlYeelaTreePermit(URL).then(() => null, err => err);

			expect(error.message).to.equal('Yeela API responded without permits');
		});
	});
});
