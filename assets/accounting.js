(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SahasraAccounting = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function amount(value) {
    return Number(value) || 0;
  }

  function monthOf(date) {
    return String(date || "").slice(0, 7);
  }

  function isLegacyCashSale(sale) {
    return !Object.prototype.hasOwnProperty.call(sale, "paymentMode");
  }

  function collectedForSale(collections, saleId, throughMonth) {
    return collections.reduce(function (total, collection) {
      if (collection.saleId !== saleId) return total;
      if (throughMonth && monthOf(collection.date) > throughMonth) return total;
      return total + amount(collection.amount);
    }, 0);
  }

  function saleBalance(sale, collections, throughMonth) {
    if (sale.paymentMode !== "credit") return 0;
    return Math.max(0, amount(sale.total) - amount(sale.paidAmount) - collectedForSale(collections, sale.id, throughMonth));
  }

  function receivableAtMonth(sales, collections, throughMonth, openingDate) {
    return sales.reduce(function (total, sale) {
      if (sale.paymentMode !== "credit" || monthOf(sale.date) > throughMonth) return total;
      if (openingDate && sale.date < openingDate && !sale.isOpeningBalance) return total;
      return total + saleBalance(sale, collections, throughMonth);
    }, 0);
  }

  function collectedInMonth(sales, collections, month) {
    var collectionTotal = collections.reduce(function (total, collection) {
      return monthOf(collection.date) === month ? total + amount(collection.amount) : total;
    }, 0);
    var saleReceipts = sales.reduce(function (total, sale) {
      if (monthOf(sale.date) !== month) return total;
      return total + (isLegacyCashSale(sale) || sale.paymentMode === "cash" ? amount(sale.total) : amount(sale.paidAmount));
    }, 0);
    return collectionTotal + saleReceipts;
  }

  function totalCollected(sales, collections) {
    var collectionTotal = collections.reduce(function (total, collection) {
      return total + amount(collection.amount);
    }, 0);
    var saleReceipts = sales.reduce(function (total, sale) {
      return total + (isLegacyCashSale(sale) || sale.paymentMode === "cash" ? amount(sale.total) : amount(sale.paidAmount));
    }, 0);
    return collectionTotal + saleReceipts;
  }

  function purchaseCashPaid(purchase) {
    return Object.prototype.hasOwnProperty.call(purchase, "paidAmount")
      ? amount(purchase.paidAmount)
      : amount(purchase.totalCost);
  }

  function withinAsOf(date, asOfDate) {
    return !asOfDate || String(date || "") <= String(asOfDate);
  }

  function isCapitalizedExpense(expense) {
    if (!expense) return false;
    if (expense.capitalized === true) return true;
    return String(expense.note || "").indexOf("Processing:") === 0;
  }

  function cashBalanceEstimate(sales, collections, purchases, expenses, monthlySummaries, openingPosition, openingCapital, asOfDate, supplierPayments) {
    supplierPayments = Array.isArray(supplierPayments) ? supplierPayments : [];
    var cutoverDate = openingPosition && String(openingPosition.date || "");
    if (cutoverDate && asOfDate && cutoverDate <= asOfDate) {
      var openingCash = amount(openingPosition.cash) + amount(openingPosition.bank);
      function inScope(date) {
        return String(date || "") >= cutoverDate && withinAsOf(date, asOfDate);
      }
      var collectionReceipts = collections.reduce(function (total, collection) {
        return inScope(collection.date) ? total + amount(collection.amount) : total;
      }, 0);
      var saleReceipts = sales.reduce(function (total, sale) {
        if (!inScope(sale.date)) return total;
        return total + (isLegacyCashSale(sale) || sale.paymentMode === "cash" ? amount(sale.total) : amount(sale.paidAmount));
      }, 0);
      var summaryReceipts = monthlySummaries.reduce(function (total, summary) {
        return inScope(summary.date) ? total + amount(summary.cashReceived) : total;
      }, 0);
      var purchaseOutflows = purchases.reduce(function (total, purchase) {
        return inScope(purchase.date) ? total + purchaseCashPaid(purchase) : total;
      }, 0);
      var expenseOutflows = expenses.reduce(function (total, expense) {
        return inScope(expense.date) ? total + amount(expense.amount) : total;
      }, 0);
      var supplierOutflows = supplierPayments.reduce(function (total, payment) {
        return inScope(payment.date) ? total + amount(payment.amount) : total;
      }, 0);
      return openingCash + collectionReceipts + saleReceipts + summaryReceipts - purchaseOutflows - expenseOutflows - supplierOutflows;
    }
    var scopedCollectionReceipts = collections.reduce(function (total, collection) {
      return withinAsOf(collection.date, asOfDate) ? total + amount(collection.amount) : total;
    }, 0);
    var scopedSaleReceipts = sales.reduce(function (total, sale) {
      if (!withinAsOf(sale.date, asOfDate)) return total;
      return total + (isLegacyCashSale(sale) || sale.paymentMode === "cash" ? amount(sale.total) : amount(sale.paidAmount));
    }, 0);
    var scopedSummaryReceipts = monthlySummaries.reduce(function (total, summary) {
      return withinAsOf(summary.date, asOfDate) ? total + amount(summary.cashReceived) : total;
    }, 0);
    var scopedPurchaseOutflows = purchases.reduce(function (total, purchase) {
      return withinAsOf(purchase.date, asOfDate) ? total + purchaseCashPaid(purchase) : total;
    }, 0);
    var scopedExpenseOutflows = expenses.reduce(function (total, expense) {
      return withinAsOf(expense.date, asOfDate) ? total + amount(expense.amount) : total;
    }, 0);
    var scopedSummarySpending = monthlySummaries.reduce(function (total, summary) {
      return withinAsOf(summary.date, asOfDate) ? total + amount(summary.spending) : total;
    }, 0);
    var scopedSupplierOutflows = supplierPayments.reduce(function (total, payment) {
      return withinAsOf(payment.date, asOfDate) ? total + amount(payment.amount) : total;
    }, 0);
    return amount(openingCapital) + scopedCollectionReceipts + scopedSaleReceipts + scopedSummaryReceipts -
      scopedPurchaseOutflows - scopedExpenseOutflows - scopedSummarySpending - scopedSupplierOutflows;
  }

  function supplierPayableSources(openingPosition, purchases) {
    var sources = openingPosition && Array.isArray(openingPosition.payables)
      ? openingPosition.payables.map(function (payable) {
        return {
          id: payable.id,
          type: "opening",
          supplier: payable.supplier,
          date: openingPosition.date,
          totalAmount: amount(payable.amount),
          paidAtPurchase: 0,
          dueAtStart: amount(payable.amount),
          productId: null
        };
      })
      : [];
    if (!Array.isArray(purchases)) return sources;
    purchases.forEach(function (purchase) {
      if (purchase.mode !== "bulk" || !purchase.date || (openingPosition && openingPosition.date && purchase.date < openingPosition.date)) return;
      var supplier = String(purchase.supplierName || "").trim();
      var totalAmount = amount(purchase.totalCost);
      var paidAtPurchase = purchaseCashPaid(purchase);
      var dueAtStart = Math.max(0, totalAmount - paidAtPurchase);
      if (!supplier || dueAtStart <= 0.005) return;
      sources.push({
        id: purchase.id,
        type: "purchase",
        supplier: supplier,
        date: purchase.date,
        totalAmount: totalAmount,
        paidAtPurchase: paidAtPurchase,
        dueAtStart: dueAtStart,
        productId: purchase.productId
      });
    });
    return sources;
  }

  function paymentPayableType(payment, sources) {
    if (payment.payableType === "opening" || payment.payableType === "purchase") return payment.payableType;
    return sources.some(function (source) { return source.type === "opening" && source.id === payment.payableId; })
      ? "opening"
      : "purchase";
  }

  function remainingSupplierPayables(openingPosition, supplierPayments, purchases) {
    var sources = supplierPayableSources(openingPosition, purchases);
    supplierPayments = Array.isArray(supplierPayments) ? supplierPayments : [];
    return sources.map(function (source) {
      var laterPaid = supplierPayments.reduce(function (total, payment) {
        return payment.payableId === source.id && paymentPayableType(payment, sources) === source.type
          ? total + amount(payment.amount)
          : total;
      }, 0);
      return {
        id: source.id,
        type: source.type,
        supplier: source.supplier,
        date: source.date,
        totalAmount: source.totalAmount,
        paidAtPurchase: source.paidAtPurchase,
        paidAmount: source.paidAtPurchase + laterPaid,
        balance: Math.max(0, source.dueAtStart - laterPaid),
        productId: source.productId
      };
    });
  }

  function validSupplierPurchases(purchases) {
    if (!Array.isArray(purchases)) return false;
    return purchases.every(function (purchase) {
      if (!purchase || typeof purchase !== "object" || Array.isArray(purchase)) return false;
      if (!Object.prototype.hasOwnProperty.call(purchase, "paidAmount")) return true;
      var paid = Number(purchase.paidAmount);
      var total = Number(purchase.totalCost);
      var due = total - paid;
      return Number.isFinite(paid) && paid >= 0 && Number.isFinite(total) && total >= 0 &&
        paid <= total + 0.005 &&
        (paid <= 0.005 || purchase.paymentMethod === "cash" || purchase.paymentMethod === "bank") &&
        (purchase.mode !== "bulk" || due <= 0.005 || (typeof purchase.supplierName === "string" && purchase.supplierName.trim().length > 0));
    });
  }

  function validSupplierPayments(payments, openingPosition, purchases) {
    if (!Array.isArray(payments)) return false;
    var sources = supplierPayableSources(openingPosition, purchases);
    var payableByKey = Object.create(null);
    sources.forEach(function (source) { payableByKey[source.type + ":" + source.id] = source; });
    var ids = new Set();
    var totals = Object.create(null);
    return payments.every(function (payment) {
      var payableType = payment ? paymentPayableType(payment, sources) : "";
      var payable = payment && payableByKey[payableType + ":" + payment.payableId];
      var paymentDate = payment && typeof payment.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payment.date)
        ? new Date(payment.date + "T00:00:00.000Z")
        : null;
      if (!payment || typeof payment.id !== "string" || !payment.id || ids.has(payment.id) ||
        (typeof payment.payableType !== "undefined" && payment.payableType !== "opening" && payment.payableType !== "purchase") ||
        !paymentDate || !Number.isFinite(paymentDate.getTime()) || paymentDate.toISOString().slice(0, 10) !== payment.date ||
        (openingPosition && openingPosition.date && payment.date < openingPosition.date) || (payable && payable.type === "purchase" && payment.date < payable.date) ||
        !payable || !Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0 ||
        (payment.method !== "cash" && payment.method !== "bank") ||
        (typeof payment.note !== "undefined" && (typeof payment.note !== "string" || payment.note.length > 100))) return false;
      ids.add(payment.id);
      var key = payableType + ":" + payment.payableId;
      totals[key] = (totals[key] || 0) + Number(payment.amount);
      return totals[key] <= payable.dueAtStart + 0.005;
    });
  }

  function isValidDateString(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    var date = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function nonNegativeNumber(value) {
    return Number.isFinite(Number(value)) && Number(value) >= 0;
  }

  function shortText(value, maxLength) {
    return typeof value === "undefined" || (typeof value === "string" && value.length <= maxLength);
  }

  function validProducts(products) {
    if (!Array.isArray(products)) return false;
    var ids = new Set();
    return products.every(function (product) {
      if (!product || typeof product !== "object" || Array.isArray(product)) return false;
      if (typeof product.id !== "string" || !product.id || ids.has(product.id)) return false;
      ids.add(product.id);
      if (typeof product.name !== "string" || !product.name.trim() || product.name.length > 80) return false;
      if (!Number.isFinite(Number(product.packGrams)) || Number(product.packGrams) <= 0) return false;
      if (!nonNegativeNumber(product.price) || !nonNegativeNumber(product.unitCost)) return false;
      if (!Number.isInteger(Number(product.stock))) return false;
      if (!nonNegativeNumber(product.rawStockKg) || !nonNegativeNumber(product.rawStockValue)) return false;
      if (typeof product.setSize !== "undefined" && product.setSize !== 10 && product.setSize !== 20) return false;
      if (typeof product.source !== "undefined" && product.source !== "bulk" && product.source !== "homemade") return false;
      return true;
    });
  }

  function validSales(sales) {
    if (!Array.isArray(sales)) return false;
    var ids = new Set();
    return sales.every(function (sale) {
      if (!sale || typeof sale !== "object" || Array.isArray(sale)) return false;
      if (typeof sale.id !== "string" || !sale.id || ids.has(sale.id)) return false;
      ids.add(sale.id);
      if (!isValidDateString(sale.date)) return false;
      if (!nonNegativeNumber(sale.total)) return false;
      if (typeof sale.paymentMode !== "undefined" && sale.paymentMode !== "cash" && sale.paymentMode !== "credit") return false;
      if (sale.paymentMode === "credit") {
        if (!nonNegativeNumber(sale.paidAmount)) return false;
        if (Number(sale.paidAmount) - Number(sale.total) > 0.005) return false;
      }
      if (typeof sale.quantity !== "undefined" && (!Number.isInteger(Number(sale.quantity)) || Number(sale.quantity) < 0)) return false;
      if (typeof sale.unitPrice !== "undefined" && !nonNegativeNumber(sale.unitPrice)) return false;
      if (typeof sale.cost !== "undefined" && !nonNegativeNumber(sale.cost)) return false;
      if (!shortText(sale.shop, 80)) return false;
      if (typeof sale.repName !== "undefined" && !shortText(sale.repName, 60)) return false;
      if (typeof sale.productId !== "undefined" && sale.productId !== null && typeof sale.productId !== "string") return false;
      if (typeof sale.deliveryId !== "undefined" && sale.deliveryId !== null && typeof sale.deliveryId !== "string") return false;
      return true;
    });
  }

  function validReturns(returns) {
    if (!Array.isArray(returns)) return false;
    var ids = new Set();
    return returns.every(function (item) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      if (typeof item.id !== "string" || !item.id || ids.has(item.id)) return false;
      ids.add(item.id);
      if (!isValidDateString(item.date)) return false;
      if (typeof item.productId !== "string" || !item.productId) return false;
      if (!Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0) return false;
      if (!nonNegativeNumber(item.total)) return false;
      if (!shortText(item.shop, 80)) return false;
      if (typeof item.restock !== "undefined" && typeof item.restock !== "boolean") return false;
      return true;
    });
  }

  function validExpenses(expenses) {
    if (!Array.isArray(expenses)) return false;
    var ids = new Set();
    return expenses.every(function (expense) {
      if (!expense || typeof expense !== "object" || Array.isArray(expense)) return false;
      if (typeof expense.id !== "string" || !expense.id || ids.has(expense.id)) return false;
      ids.add(expense.id);
      if (!isValidDateString(expense.date)) return false;
      if (!Number.isFinite(Number(expense.amount)) || Number(expense.amount) <= 0) return false;
      if (typeof expense.category !== "string" || !expense.category.trim() || expense.category.length > 60) return false;
      if (!shortText(expense.note, 200)) return false;
      return true;
    });
  }

  function validCollections(collections) {
    if (!Array.isArray(collections)) return false;
    var ids = new Set();
    return collections.every(function (collection) {
      if (!collection || typeof collection !== "object" || Array.isArray(collection)) return false;
      if (typeof collection.id !== "string" || !collection.id || ids.has(collection.id)) return false;
      ids.add(collection.id);
      if (typeof collection.saleId !== "string" || !collection.saleId) return false;
      if (!isValidDateString(collection.date)) return false;
      if (!Number.isFinite(Number(collection.amount)) || Number(collection.amount) <= 0) return false;
      if (!shortText(collection.note, 120)) return false;
      return true;
    });
  }

  function validMonthlySummaries(summaries) {
    if (!Array.isArray(summaries)) return false;
    var ids = new Set();
    return summaries.every(function (summary) {
      if (!summary || typeof summary !== "object" || Array.isArray(summary)) return false;
      if (typeof summary.id !== "string" || !summary.id || ids.has(summary.id)) return false;
      ids.add(summary.id);
      if (typeof summary.date !== "string" || !/^\d{4}-\d{2}-01$/.test(summary.date) || !isValidDateString(summary.date)) return false;
      if (!nonNegativeNumber(summary.income) || !nonNegativeNumber(summary.cashReceived) || !nonNegativeNumber(summary.spending)) return false;
      if (!shortText(summary.note, 300)) return false;
      return true;
    });
  }

  function validShopNames(shops) {
    if (typeof shops === "undefined") return true;
    if (!Array.isArray(shops)) return false;
    return shops.every(function (name) { return typeof name === "string" && name.length <= 80; });
  }

  function validShopMeta(shopMeta) {
    if (typeof shopMeta === "undefined" || shopMeta === null) return true;
    if (typeof shopMeta !== "object" || Array.isArray(shopMeta)) return false;
    return Object.keys(shopMeta).every(function (name) {
      var meta = shopMeta[name];
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
      return shortText(meta.route || "", 60) && shortText(meta.phone || "", 25);
    });
  }

  function validDeliveries(deliveries, sales) {
    if (!Array.isArray(deliveries)) return false;
    var ids = new Set();
    var saleIds = new Set((sales || []).map(function (sale) { return sale.id; }));
    return deliveries.every(function (delivery) {
      if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) return false;
      if (typeof delivery.id !== "string" || !delivery.id || ids.has(delivery.id)) return false;
      ids.add(delivery.id);
      if (!isValidDateString(delivery.date)) return false;
      if (typeof delivery.shop !== "string" || !delivery.shop.trim() || delivery.shop.length > 80) return false;
      if (typeof delivery.driver !== "string" || delivery.driver.length > 80) return false;
      if (typeof delivery.route !== "string" || delivery.route.length > 80) return false;
      if (typeof delivery.vehicle !== "string" || delivery.vehicle.length > 80) return false;
      if (delivery.status !== "pending" && delivery.status !== "in_transit" && delivery.status !== "delivered" && delivery.status !== "settled") return false;
      if (!nonNegativeNumber(delivery.expectedTotal)) return false;
      if (!nonNegativeNumber(delivery.collectedCash)) return false;
      if (!nonNegativeNumber(delivery.creditAmount)) return false;
      if (Math.abs(Number(delivery.collectedCash) + Number(delivery.creditAmount) - Number(delivery.expectedTotal)) > 0.005) return false;
      if (typeof delivery.collectedAt !== "undefined" && delivery.collectedAt !== null && typeof delivery.collectedAt !== "string") return false;
      if (!Array.isArray(delivery.saleIds)) return false;
      if (!delivery.saleIds.every(function (sid) { return typeof sid === "string" && saleIds.has(sid); })) return false;
      if (delivery.status === "settled" && !delivery.collectedAt) return false;
      return true;
    });
  }

  function validVanLoads(vanLoads) {
    if (!Array.isArray(vanLoads)) return false;
    var ids = new Set();
    return vanLoads.every(function (load) {
      if (!load || typeof load !== "object" || Array.isArray(load)) return false;
      if (typeof load.id !== "string" || !load.id || ids.has(load.id)) return false;
      ids.add(load.id);
      if (!isValidDateString(load.date)) return false;
      if (!shortText(load.repName || "", 60) || !shortText(load.route || "", 60) || !shortText(load.note || "", 200)) return false;
      if (load.status !== "open" && load.status !== "settled") return false;
      if (!Array.isArray(load.items)) return false;
      var validItems = load.items.every(function (item) {
        return item && typeof item.productId === "string" && item.productId &&
          nonNegativeNumber(item.issuedPacks) &&
          (typeof item.returnedPacks === "undefined" || nonNegativeNumber(item.returnedPacks));
      });
      if (!validItems) return false;
      if (typeof load.cashHandedOver !== "undefined" && !nonNegativeNumber(load.cashHandedOver)) return false;
      if (typeof load.expectedCash !== "undefined" && !nonNegativeNumber(load.expectedCash)) return false;
      return true;
    });
  }

  function validCheques(cheques) {
    if (!Array.isArray(cheques)) return false;
    var ids = new Set();
    return cheques.every(function (cheque) {
      if (!cheque || typeof cheque !== "object" || Array.isArray(cheque)) return false;
      if (typeof cheque.id !== "string" || !cheque.id || ids.has(cheque.id)) return false;
      ids.add(cheque.id);
      if (cheque.direction !== "received" && cheque.direction !== "issued") return false;
      if (!shortText(cheque.party, 80) || !String(cheque.party || "").trim()) return false;
      if (!shortText(cheque.bank || "", 60) || !shortText(cheque.chequeNo || "", 40) || !shortText(cheque.note || "", 180)) return false;
      if (!nonNegativeNumber(cheque.amount) || Number(cheque.amount) <= 0) return false;
      if (!isValidDateString(cheque.dueDate)) return false;
      if (typeof cheque.issueDate !== "undefined" && cheque.issueDate && !isValidDateString(cheque.issueDate)) return false;
      if (cheque.status !== "pending" && cheque.status !== "cleared" && cheque.status !== "bounced") return false;
      return true;
    });
  }

  function validChangeRequests(requests) {
    if (!Array.isArray(requests)) return false;
    var ids = new Set();
    return requests.every(function (req) {
      if (!req || typeof req !== "object" || Array.isArray(req)) return false;
      if (typeof req.id !== "string" || !req.id || ids.has(req.id)) return false;
      ids.add(req.id);
      if (req.type !== "purchase_edit" && req.type !== "purchase_delete") return false;
      if (typeof req.purchaseId !== "string" || !req.purchaseId) return false;
      if (req.status !== "pending" && req.status !== "approved" && req.status !== "rejected") return false;
      if (!shortText(req.requestedBy || "", 60) || !shortText(req.requestedAt || "", 40) || !shortText(req.note || "", 200)) return false;
      if (typeof req.reviewedBy !== "undefined" && !shortText(req.reviewedBy || "", 60)) return false;
      if (typeof req.reviewedAt !== "undefined" && !shortText(req.reviewedAt || "", 40)) return false;
      if (typeof req.before !== "undefined" && (!req.before || typeof req.before !== "object" || Array.isArray(req.before))) return false;
      if (typeof req.after !== "undefined" && (!req.after || typeof req.after !== "object" || Array.isArray(req.after))) return false;
      return true;
    });
  }

  function validExpenseCategories(cats) {
    if (!Array.isArray(cats)) return false;
    return cats.every(function (c) { return typeof c === "string" && c.trim().length > 0 && c.length <= 50; });
  }

  function validStaffPermissions(perms) {
    if (!perms || typeof perms !== "object" || Array.isArray(perms)) return false;
    return Object.keys(perms).every(function (k) { return typeof perms[k] === "boolean"; });
  }

  function validUserPermissions(userPerms) {
    if (!userPerms || typeof userPerms !== "object" || Array.isArray(userPerms)) return false;
    return Object.keys(userPerms).every(function (uid) {
      return validStaffPermissions(userPerms[uid]);
    });
  }

  function validCostingSettings(cfg) {
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return false;
    return Object.keys(cfg).every(function (k) { return nonNegativeNumber(cfg[k]); });
  }

  function validLedgerState(state) {
    if (!state || typeof state !== "object" || Array.isArray(state)) return false;
    return validProducts(state.products) &&
      validSales(state.sales) &&
      validExpenses(state.expenses) &&
      validCollections(state.collections) &&
      validMonthlySummaries(state.monthlySummaries) &&
      validShopNames(state.shops) &&
      validShopMeta(state.shopMeta) &&
      (typeof state.expenseCategories === "undefined" || validExpenseCategories(state.expenseCategories)) &&
      (typeof state.staffPermissions === "undefined" || validStaffPermissions(state.staffPermissions)) &&
      (typeof state.userPermissions === "undefined" || validUserPermissions(state.userPermissions)) &&
      (typeof state.costingSettings === "undefined" || validCostingSettings(state.costingSettings)) &&
      (typeof state.processingRatePerPacket === "undefined" || nonNegativeNumber(state.processingRatePerPacket)) &&
      (typeof state.returns === "undefined" || validReturns(state.returns)) &&
      (typeof state.deliveries === "undefined" || validDeliveries(state.deliveries, state.sales)) &&
      (typeof state.vanLoads === "undefined" || validVanLoads(state.vanLoads)) &&
      (typeof state.cheques === "undefined" || validCheques(state.cheques)) &&
      (typeof state.changeRequests === "undefined" || validChangeRequests(state.changeRequests));
  }

  function baseProductName(name) {
    return String(name || "")
      .replace(/\s*(?:\(\s*(100|50)\s*\/?=?\s*\)|(?:100|50)\s*\/?=)\s*$/i, "")
      .replace(/\s+(100|50)\s*$/i, "")
      .trim();
  }

  function openingInventoryValue(openingPosition) {
    var inventory = openingPosition && Array.isArray(openingPosition.inventory) ? openingPosition.inventory : [];
    return inventory.reduce(function (total, item) {
      return total + amount(item.finishedValue) + amount(item.rawValue);
    }, 0);
  }

  function validOpeningPosition(position, products) {
    if (position === null || typeof position === "undefined") return true;
    if (!position || typeof position !== "object" || Array.isArray(position) ||
      typeof position.date !== "string" || !/^\d{4}-\d{2}-01$/.test(position.date) ||
      !Number.isFinite(Date.parse(position.date + "T00:00:00Z")) ||
      !Number.isFinite(Number(position.cash)) || Number(position.cash) < 0 ||
      !Number.isFinite(Number(position.bank)) || Number(position.bank) < 0 ||
      !Array.isArray(position.inventory) || !Array.isArray(position.receivables) ||
      !Array.isArray(position.payables)) return false;
    var productIds = new Set((products || []).map(function (product) { return product.id; }));
    var seenProducts = new Set();
    var validInventory = position.inventory.every(function (item) {
      if (!item || typeof item.productId !== "string" || !productIds.has(item.productId) || seenProducts.has(item.productId) ||
        !Number.isInteger(Number(item.packs)) || Number(item.packs) < 0 ||
        !Number.isFinite(Number(item.finishedValue)) || Number(item.finishedValue) < 0 ||
        (Number(item.packs) === 0 && Number(item.finishedValue) > 0.005) ||
        !Number.isFinite(Number(item.rawKg)) || Number(item.rawKg) < 0 ||
        !Number.isFinite(Number(item.rawValue)) || Number(item.rawValue) < 0 ||
        (Number(item.rawKg) === 0 && Number(item.rawValue) > 0.005)) return false;
      seenProducts.add(item.productId);
      return true;
    });
    function validBalances(items, nameKey) {
      var names = new Set();
      var ids = new Set();
      return items.every(function (item) {
        if (!item || typeof item.id !== "string" || !item.id ||
          typeof item[nameKey] !== "string" || !item[nameKey].trim() ||
          !Number.isFinite(Number(item.amount)) || Number(item.amount) <= 0 ||
          ids.has(item.id) || names.has(item[nameKey].trim().toLocaleLowerCase())) return false;
        ids.add(item.id);
        names.add(item[nameKey].trim().toLocaleLowerCase());
        return true;
      });
    }
    return validInventory && validBalances(position.receivables, "shop") && validBalances(position.payables, "supplier") &&
      (typeof position.loanBalance === "undefined" || (Number.isFinite(Number(position.loanBalance)) && Number(position.loanBalance) >= 0));
  }

  function inventorySnapshot(products, purchases, sales, returns, throughMonth, openingPosition) {
    var balances = {};
    products.forEach(function (product) {
      balances[product.id] = { packs: 0, finishedValue: 0, rawKg: 0, rawValue: 0 };
    });
    var openingDate = openingPosition && String(openingPosition.date || "");
    var openingMonth = monthOf(openingDate);
    if (openingDate && openingMonth <= throughMonth && Array.isArray(openingPosition.inventory)) {
      openingPosition.inventory.forEach(function (item) {
        var balance = balances[item.productId];
        if (!balance) return;
        balance.packs += amount(item.packs);
        balance.finishedValue += amount(item.finishedValue);
        balance.rawKg += amount(item.rawKg);
        balance.rawValue += amount(item.rawValue);
      });
    }
    var events = purchases.map(function (item) {
      return Object.assign({ inventoryEvent: "purchase" }, item);
    }).concat(sales.filter(function (item) { return !item.isOpeningBalance; }).map(function (item) {
      return Object.assign({ inventoryEvent: "sale" }, item);
    })).concat(returns.map(function (item) {
      return Object.assign({ inventoryEvent: "return" }, item);
    })).filter(function (item) {
      return item.date && monthOf(item.date) <= throughMonth && (!openingDate || monthOf(openingDate) > throughMonth || item.date >= openingDate);
    });
    events.sort(function (a, b) {
      function eventOrder(item) {
        if (item.inventoryEvent === "sale") return 2;
        if (item.inventoryEvent === "return") return 3;
        if (item.mode === "adjustment") return 4;
        return item.mode === "processing" ? 1 : 0;
      }
      return a.date.localeCompare(b.date) || eventOrder(a) - eventOrder(b) || String(a.id).localeCompare(String(b.id));
    });
    events.forEach(function (item) {
      var balance = balances[item.productId];
      if (!balance) return;
      if (item.inventoryEvent === "sale") {
        balance.packs -= amount(item.quantity);
        balance.finishedValue -= amount(item.cost);
        return;
      }
      if (item.inventoryEvent === "return") {
        if (item.restock) {
          balance.packs += amount(item.quantity);
          var returnUnitCost = Number(item.unitCost);
          if (!Number.isFinite(returnUnitCost)) {
            var returnProduct = products.find(function (product) { return product.id === item.productId; });
            returnUnitCost = returnProduct ? amount(returnProduct.unitCost) : 0;
          }
          balance.finishedValue += amount(item.quantity) * returnUnitCost;
        }
        return;
      }
      if (item.mode === "adjustment") {
        balance.packs += amount(item.packDelta);
        balance.finishedValue += amount(item.finishedValueDelta);
        balance.rawKg += amount(item.rawKgDelta);
        balance.rawValue += amount(item.rawValueDelta);
        return;
      }
      if (item.mode === "processing") {
        var rawSourceId = item.rawSourceId || item.productId;
        if (amount(item.usedKg) > 0) {
          var outputProduct = products.find(function (product) { return product.id === item.productId; });
          var rawBalance = balances[rawSourceId];
          var matchingRawSource = !rawBalance || rawBalance.rawKg + 0.0001 < amount(item.usedKg) || rawBalance.rawValue + 0.01 < amount(item.usedCost)
            ? products.find(function (product) {
              return product.id !== item.productId && baseProductName(product.name) === baseProductName(outputProduct && outputProduct.name);
            })
            : null;
          if (matchingRawSource) rawSourceId = matchingRawSource.id;
        }
        var rawBalance = balances[rawSourceId];
        if (rawBalance && amount(item.usedKg) > 0) {
          rawBalance.rawKg -= amount(item.usedKg);
          rawBalance.rawValue -= amount(item.usedCost);
        }
        balance.packs += amount(item.packs);
        balance.finishedValue += amount(item.finishedCost);
        return;
      }
      if (item.mode === "bulk") {
        balance.rawKg += amount(item.kilos);
        balance.rawValue += amount(item.totalCost);
        if (typeof item.usedKg === "number") {
          balance.rawKg -= amount(item.usedKg);
          balance.rawValue -= amount(item.usedCost);
          balance.packs += amount(item.packs);
          balance.finishedValue += typeof item.finishedCost === "number" ? item.finishedCost : amount(item.usedCost);
        }
        return;
      }
      balance.packs += amount(item.packs);
      balance.finishedValue += typeof item.finishedCost === "number" ? item.finishedCost : amount(item.totalCost);
    });
    return Object.keys(balances).reduce(function (total, productId) {
      var balance = balances[productId];
      total.packs += balance.packs;
      total.finishedValue += balance.finishedValue;
      total.rawKg += balance.rawKg;
      total.rawValue += balance.rawValue;
      total.totalValue += balance.finishedValue + balance.rawValue;
      return total;
    }, { packs: 0, finishedValue: 0, rawKg: 0, rawValue: 0, totalValue: 0, byProduct: balances });
  }

  return {
    baseProductName: baseProductName,
    collectedForSale: collectedForSale,
    saleBalance: saleBalance,
    receivableAtMonth: receivableAtMonth,
    collectedInMonth: collectedInMonth,
    totalCollected: totalCollected,
    purchaseCashPaid: purchaseCashPaid,
    inventorySnapshot: inventorySnapshot,
    openingInventoryValue: openingInventoryValue,
    cashBalanceEstimate: cashBalanceEstimate,
    isCapitalizedExpense: isCapitalizedExpense,
    validOpeningPosition: validOpeningPosition,
    remainingSupplierPayables: remainingSupplierPayables,
    validSupplierPayments: validSupplierPayments,
    validSupplierPurchases: validSupplierPurchases,
    validProducts: validProducts,
    validSales: validSales,
    validReturns: validReturns,
    validExpenses: validExpenses,
    validCollections: validCollections,
    validMonthlySummaries: validMonthlySummaries,
    validDeliveries: validDeliveries,
    validLedgerState: validLedgerState
  };
});
