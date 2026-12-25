"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const accounting = require("../assets/accounting");

test("receivables include only collections received by the report month", function () {
  const sales = [
    { id: "credit-1", date: "2026-12-01", total: 1000, paidAmount: 100, paymentMode: "credit" },
    { id: "credit-2", date: "2027-01-01", total: 500, paidAmount: 0, paymentMode: "credit" }
  ];
  const collections = [
    { saleId: "credit-1", date: "2026-12-15", amount: 300 },
    { saleId: "credit-1", date: "2027-01-05", amount: 200 }
  ];

  assert.equal(accounting.receivableAtMonth(sales, collections, "2026-12"), 600);
  assert.equal(accounting.receivableAtMonth(sales, collections, "2027-01"), 900);
});

test("cutover receivable replaces pre-cutover bills with opening balances", function () {
  const sales = [
    { id: "legacy", date: "2026-12-10", paymentMode: "credit", total: 500, paidAmount: 0 },
    { id: "opening", date: "2027-01-01", paymentMode: "credit", total: 300, paidAmount: 0, isOpeningBalance: true },
    { id: "new", date: "2027-01-02", paymentMode: "credit", total: 200, paidAmount: 50 }
  ];

  assert.equal(accounting.receivableAtMonth(sales, [], "2026-12"), 500);
  assert.equal(accounting.receivableAtMonth(sales, [], "2027-01", "2027-01-01"), 450);
});

test("cash sales, partial credit receipts, collections and legacy sales are counted once", function () {
  const sales = [
    { id: "cash", date: "2026-12-20", total: 800, paidAmount: 0, paymentMode: "cash" },
    { id: "credit", date: "2026-12-21", total: 1000, paidAmount: 200, paymentMode: "credit" },
    { id: "legacy", date: "2026-12-22", total: 150 }
  ];
  const collections = [
    { saleId: "credit", date: "2026-12-22", amount: 300 },
    { saleId: "credit", date: "2027-01-02", amount: 100 }
  ];

  assert.equal(accounting.collectedInMonth(sales, collections, "2026-12"), 1450);
  assert.equal(accounting.totalCollected(sales, collections), 1550);
  assert.equal(accounting.saleBalance(sales[1], collections, "2026-12"), 500);
});

test("inventory replay carries raw cost through processing, sale and restocked return", function () {
  const products = [
    { id: "mixture", name: "Mixture bite (100/=)", unitCost: 120 }
  ];
  const purchases = [
    { id: "buy", date: "2026-12-01", productId: "mixture", mode: "bulk", kilos: 2, totalCost: 2000, usedKg: 0, usedCost: 0, packs: 0, finishedCost: 0 },
    { id: "process", date: "2026-12-02", productId: "mixture", mode: "processing", usedKg: 1, usedCost: 1000, packs: 10, finishedCost: 1200 }
  ];
  const sales = [
    { id: "sale", date: "2026-12-03", productId: "mixture", quantity: 4, cost: 480 }
  ];
  const returns = [
    { id: "return", date: "2026-12-04", productId: "mixture", quantity: 1, restock: true, unitCost: 120 }
  ];

  assert.deepEqual(
    accounting.inventorySnapshot(products, purchases, sales, returns, "2026-12"),
    { packs: 7, finishedValue: 840, rawKg: 1, rawValue: 1000, totalValue: 1840 }
  );
});

test("cutover inventory preserves pre-cutover reports and starts later reports from the opening count", function () {
  const products = [
    { id: "snack", name: "Snack (100/=)", unitCost: 100 }
  ];
  const purchases = [
    { id: "old-purchase", date: "2026-12-01", productId: "snack", mode: "homemade", packs: 10, totalCost: 1000, finishedCost: 1000 },
    { id: "new-purchase", date: "2027-01-05", productId: "snack", mode: "homemade", packs: 2, totalCost: 200, finishedCost: 200 }
  ];
  const sales = [
    { id: "old-sale", date: "2026-12-10", productId: "snack", quantity: 2, cost: 200 },
    { id: "new-sale", date: "2027-01-06", productId: "snack", quantity: 1, cost: 100 }
  ];
  const openingPosition = {
    date: "2027-01-01",
    inventory: [{ productId: "snack", packs: 5, finishedValue: 500, rawKg: 1, rawValue: 250 }]
  };

  assert.deepEqual(
    accounting.inventorySnapshot(products, purchases, sales, [], "2026-12", openingPosition),
    { packs: 8, finishedValue: 800, rawKg: 0, rawValue: 0, totalValue: 800 }
  );
  assert.deepEqual(
    accounting.inventorySnapshot(products, purchases, sales, [], "2027-01", openingPosition),
    { packs: 6, finishedValue: 600, rawKg: 1, rawValue: 250, totalValue: 850 }
  );
  assert.equal(accounting.openingInventoryValue(openingPosition), 750);
});

test("cash estimate starts from cutover cash and ignores earlier movements", function () {
  const sales = [
    { date: "2026-12-20", total: 900, paymentMode: "cash" },
    { date: "2027-01-02", total: 200, paymentMode: "cash" },
    { date: "2027-01-03", total: 500, paidAmount: 50, paymentMode: "credit" }
  ];
  const collections = [
    { date: "2026-12-25", amount: 700 },
    { date: "2027-01-04", amount: 80 }
  ];
  const purchases = [
    { date: "2026-12-30", totalCost: 600 },
    { date: "2027-01-05", totalCost: 400 }
  ];
  const expenses = [
    { date: "2026-12-31", amount: 300 },
    { date: "2027-01-06", amount: 100 }
  ];
  const openingPosition = { date: "2027-01-01", cash: 1000, bank: 500 };

  assert.equal(
    accounting.cashBalanceEstimate(sales, collections, purchases, expenses, [], openingPosition, 0, "2027-01-06"),
    1330
  );
  // Before the cutover date the estimate falls back to opening capital and only counts
  // movements dated on or before the as-of date (2027 records are excluded).
  assert.equal(
    accounting.cashBalanceEstimate(sales, collections, purchases, expenses, [], openingPosition, 100, "2026-12-31"),
    800
  );
});

test("cash estimate ignores movements dated after the as-of date in both branches", function () {
  const openingPosition = { date: "2027-01-01", cash: 1000, bank: 500 };
  const sales = [
    { date: "2027-01-02", total: 200, paymentMode: "cash" },
    { date: "2027-02-02", total: 900, paymentMode: "cash" }
  ];
  const collections = [
    { date: "2027-01-04", amount: 80 },
    { date: "2027-02-04", amount: 120 }
  ];
  const purchases = [
    { date: "2027-01-05", totalCost: 400 },
    { date: "2027-02-05", totalCost: 700 }
  ];
  const expenses = [
    { date: "2027-01-06", amount: 100 },
    { date: "2027-02-06", amount: 250 }
  ];
  const summaries = [
    { date: "2027-01-01", income: 0, cashReceived: 0, spending: 0 },
    { date: "2027-02-01", income: 0, cashReceived: 500, spending: 600 }
  ];

  assert.equal(
    accounting.cashBalanceEstimate(sales, collections, purchases, expenses, summaries, openingPosition, 0, "2027-01-31"),
    1280
  );
  assert.equal(
    accounting.cashBalanceEstimate(sales, collections, purchases, expenses, summaries, null, 500, "2027-01-31"),
    280
  );
});

test("processing fees are recognised by flag even when the note text is edited", function () {
  assert.equal(accounting.isCapitalizedExpense({ amount: 500, note: "Processing: Mix (Kamal)" }), true);
  assert.equal(accounting.isCapitalizedExpense({ amount: 500, note: "edited note", capitalized: true }), true);
  assert.equal(accounting.isCapitalizedExpense({ amount: 500, note: "ලේබල්" }), false);
  assert.equal(accounting.isCapitalizedExpense(null), false);
});


test("supplier payments reduce opening payables and cash exactly once", function () {
  const openingPosition = {
    date: "2027-01-01",
    cash: 400,
    bank: 600,
    payables: [{ id: "ap-1", supplier: "Supplier A", amount: 500 }]
  };
  const payments = [
    { id: "pay-1", date: "2027-01-05", payableId: "ap-1", amount: 125, method: "bank", note: "Receipt 1" }
  ];

  assert.deepEqual(accounting.remainingSupplierPayables(openingPosition, payments), [
    { id: "ap-1", type: "opening", supplier: "Supplier A", date: "2027-01-01", totalAmount: 500, paidAtPurchase: 0, paidAmount: 125, balance: 375, productId: null }
  ]);
  assert.equal(accounting.cashBalanceEstimate([], [], [], [], [], openingPosition, 0, "2027-01-05", payments), 875);
  assert.equal(accounting.validSupplierPayments(payments, openingPosition), true);
  assert.equal(accounting.validSupplierPayments(payments.concat({
    id: "pay-2", date: "2027-01-06", payableId: "ap-1", amount: 400, method: "cash"
  }), openingPosition), false);
  assert.equal(accounting.validSupplierPayments([{
    id: "bad-date", date: "2027-02-31", payableId: "ap-1", amount: 10, method: "cash"
  }], openingPosition), false);
});

test("credit purchases track initial and later supplier payments separately", function () {
  const openingPosition = {
    date: "2027-01-01",
    cash: 1000,
    bank: 0,
    payables: []
  };
  const purchases = [{
    id: "buy-1",
    date: "2027-01-03",
    productId: "snack",
    mode: "bulk",
    supplierName: "Supplier B",
    totalCost: 400,
    paidAmount: 100,
    paymentMethod: "cash"
  }];
  const payments = [{
    id: "pay-1",
    date: "2027-01-05",
    payableType: "purchase",
    payableId: "buy-1",
    amount: 150,
    method: "bank"
  }];

  assert.deepEqual(accounting.remainingSupplierPayables(openingPosition, payments, purchases), [
    { id: "buy-1", type: "purchase", supplier: "Supplier B", date: "2027-01-03", totalAmount: 400, paidAtPurchase: 100, paidAmount: 250, balance: 150, productId: "snack" }
  ]);
  assert.equal(accounting.cashBalanceEstimate([], [], purchases, [], [], openingPosition, 0, "2027-01-05", payments), 750);
  assert.equal(accounting.validSupplierPurchases(purchases), true);
  assert.equal(accounting.validSupplierPayments(payments, openingPosition, purchases), true);
  assert.equal(accounting.validSupplierPayments([Object.assign({}, payments[0], { date: "2027-01-02" })], openingPosition, purchases), false);
  assert.equal(accounting.validSupplierPurchases([Object.assign({}, purchases[0], { paidAmount: 401 })]), false);
  assert.equal(accounting.validSupplierPurchases([Object.assign({}, purchases[0], { supplierName: "" })]), false);
});

test("opening position validation rejects duplicate and unknown balance rows", function () {
  const products = [{ id: "snack" }];
  const openingPosition = {
    date: "2027-01-01",
    cash: 1000,
    bank: 500,
    inventory: [{ productId: "snack", packs: 10, finishedValue: 800, rawKg: 2, rawValue: 400 }],
    receivables: [{ id: "ar-1", shop: "Shop A", amount: 300 }],
    payables: [{ id: "ap-1", supplier: "Supplier A", amount: 250 }],
    loanBalance: 12000
  };

  assert.equal(accounting.validOpeningPosition(openingPosition, products), true);
  assert.equal(accounting.validOpeningPosition(Object.assign({}, openingPosition, { date: "2027-01-02" }), products), false);
  assert.equal(accounting.validOpeningPosition(Object.assign({}, openingPosition, {
    receivables: [{ id: "ar-1", shop: "Shop A", amount: 300 }, { id: "ar-2", shop: "shop a", amount: 50 }]
  }), products), false);
  assert.equal(accounting.validOpeningPosition(Object.assign({}, openingPosition, {
    inventory: [{ productId: "unknown", packs: 1, finishedValue: 1, rawKg: 0, rawValue: 0 }]
  }), products), false);
  assert.equal(accounting.validOpeningPosition(Object.assign({}, openingPosition, {
    inventory: [{ productId: "snack", packs: 0, finishedValue: 1, rawKg: 0, rawValue: 0 }]
  }), products), false);
});

function ledgerFixture() {
  return {
    products: [{
      id: "prod-1", name: "Mix (100/=)", source: "bulk", packGrams: 45, setSize: 10,
      price: 80, retailPrice: 100, stock: 12, unitCost: 48, rawStockKg: 1.5, rawStockValue: 620
    }],
    sales: [
      { id: "sale-1", date: "2026-12-05", productId: "prod-1", quantity: 10, unitPrice: 80, total: 800, cost: 480, paymentMode: "cash", shop: "Shop A", paidAmount: 800 },
      { id: "sale-2", date: "2026-12-06", productId: "prod-1", quantity: 5, unitPrice: 80, total: 400, cost: 240, paymentMode: "credit", shop: "Shop A", paidAmount: 100 },
      { id: "opening-1", date: "2027-01-01", productId: null, quantity: 0, unitPrice: 0, total: 300, cost: 0, paymentMode: "credit", shop: "Shop B", paidAmount: 0, isOpeningBalance: true },
      { id: "legacy-1", date: "2026-11-09", productId: "prod-1", quantity: 2, total: 160, cost: 96 }
    ],
    returns: [{ id: "ret-1", date: "2026-12-07", shop: "Shop A", productId: "prod-1", quantity: 1, unitPrice: 80, unitCost: 48, total: 80, restock: true }],
    expenses: [{ id: "exp-1", date: "2026-12-08", category: "ලේබල්", amount: 250, note: "labels" }],
    collections: [{ id: "col-1", saleId: "sale-2", date: "2026-12-20", amount: 150, note: "" }],
    monthlySummaries: [{ id: "sum-1", date: "2026-11-01", income: 11280, cashReceived: 11280, spending: 11880, note: "book totals" }],
    shops: ["Shop A", "Shop B"]
  };
}

test("ledger state validation accepts realistic records including legacy and opening balance rows", function () {
  assert.equal(accounting.validLedgerState(ledgerFixture()), true);
});

test("ledger state validation rejects broken sales, products, expenses, collections, returns and summaries", function () {
  const fixture = ledgerFixture();
  const sale = fixture.sales[1];
  const product = fixture.products[0];
  const expense = fixture.expenses[0];
  const collection = fixture.collections[0];
  const returnItem = fixture.returns[0];
  const summary = fixture.monthlySummaries[0];

  assert.equal(accounting.validSales([Object.assign({}, sale, { paidAmount: 500 })]), false);
  assert.equal(accounting.validSales([Object.assign({}, sale, { date: "2027-02-31" })]), false);
  assert.equal(accounting.validSales([Object.assign({}, sale, { total: -5 })]), false);
  assert.equal(accounting.validSales([Object.assign({}, sale, { paymentMode: "cheque" })]), false);
  assert.equal(accounting.validSales([fixture.sales[0], fixture.sales[0]]), false);
  assert.equal(accounting.validProducts([Object.assign({}, product, { stock: -1 })]), false);
  assert.equal(accounting.validProducts([Object.assign({}, product, { stock: 1.5 })]), false);
  assert.equal(accounting.validProducts([Object.assign({}, product, { packGrams: 0 })]), false);
  assert.equal(accounting.validProducts([Object.assign({}, product, { name: "  " })]), false);
  assert.equal(accounting.validExpenses([Object.assign({}, expense, { amount: 0 })]), false);
  assert.equal(accounting.validExpenses([Object.assign({}, expense, { category: "  " })]), false);
  assert.equal(accounting.validCollections([Object.assign({}, collection, { amount: -1 })]), false);
  assert.equal(accounting.validCollections([Object.assign({}, collection, { saleId: "" })]), false);
  assert.equal(accounting.validReturns([Object.assign({}, returnItem, { quantity: 0 })]), false);
  assert.equal(accounting.validReturns([Object.assign({}, returnItem, { restock: "yes" })]), false);
  assert.equal(accounting.validMonthlySummaries([Object.assign({}, summary, { date: "2026-11-15" })]), false);
  assert.equal(accounting.validLedgerState(Object.assign({}, fixture, { returns: [{ id: "x", date: "bad" }] })), false);
  assert.equal(accounting.validLedgerState(Object.assign({}, fixture, { shops: [42] })), false);
  assert.equal(accounting.validLedgerState(null), false);
});
