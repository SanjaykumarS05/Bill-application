const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const sqlite3 = require('sqlite3').verbose();

const PASSWORD_SALT = 'gst-local-app-v2';
const LEGACY_PASSWORD_SALTS = ['gst-local-app-v1'];
const BACKUP_SMTP_APP_PASSWORD = process.env.GST_BACKUP_SMTP_APP_PASSWORD || 'wdsa xaaq obqx vqma';
let db;
let dbFilePath = '';

if (process.platform === 'win32') {
  app.setAppUserModelId('com.local.billingapp');
}

// Use a local project runtime path in development to avoid host profile conflicts.
if (!app.isPackaged) {
  try {
    const runtimeRoot = path.join(__dirname, '.dev-runtime');
    const runtimeUserData = path.join(runtimeRoot, 'user-data');
    const runtimeSessionData = path.join(runtimeRoot, 'session-data');
    const runtimeCrashData = path.join(runtimeRoot, 'crash-dumps');
    fs.mkdirSync(runtimeUserData, { recursive: true });
    fs.mkdirSync(runtimeSessionData, { recursive: true });
    fs.mkdirSync(runtimeCrashData, { recursive: true });
    app.setPath('userData', runtimeUserData);
    app.setPath('sessionData', runtimeSessionData);
    app.setPath('crashDumps', runtimeCrashData);
    app.commandLine.appendSwitch('disk-cache-dir', path.join(runtimeRoot, 'cache'));
  } catch (_error) {
    // Continue with defaults in dev if runtime paths cannot be configured.
  }
}


// Optional: force runtime data into temp only when explicitly enabled.
if (String(process.env.GST_FORCE_TEMP_RUNTIME || '') === '1') {
  try {
    const runtimeRoot = path.join(app.getPath('temp'), 'gst-billing-runtime');
    const runtimeUserData = path.join(runtimeRoot, 'user-data');
    const runtimeSessionData = path.join(runtimeRoot, 'session-data');
    const runtimeCrashData = path.join(runtimeRoot, 'crash-dumps');
    fs.mkdirSync(runtimeUserData, { recursive: true });
    fs.mkdirSync(runtimeSessionData, { recursive: true });
    fs.mkdirSync(runtimeCrashData, { recursive: true });
    app.setPath('userData', runtimeUserData);
    app.setPath('sessionData', runtimeSessionData);
    app.setPath('crashDumps', runtimeCrashData);
  } catch (_error) {
    // Continue with defaults if runtime paths cannot be configured.
  }

  try {
    const safeCacheDir = path.join(app.getPath('temp'), 'gst-billing-cache');
    fs.mkdirSync(safeCacheDir, { recursive: true });
    app.commandLine.appendSwitch('disk-cache-dir', safeCacheDir);
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  } catch (_error) {
    // Continue with defaults if cache path cannot be configured.
  }
}

function hashPassword(password) {
  return crypto
    .createHash('sha256')
    .update(`${password}:${PASSWORD_SALT}`)
    .digest('hex');
}

function hashPasswordWithSalt(password, salt) {
  return crypto.createHash('sha256').update(`${password}:${salt}`).digest('hex');
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) {
        reject(err);
        return;
      }
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(row);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(rows);
    });
  });
}

async function ensureColumn(tableName, columnName, sqlDefinition) {
  const columns = await all(`PRAGMA table_info(${tableName})`);
  const exists = columns.some((column) => column.name === columnName);
  if (!exists) {
    await run(`ALTER TABLE ${tableName} ADD COLUMN ${sqlDefinition}`);
  }
}

async function ensureSetting(key, value) {
  await run('INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES (?, ?)', [
    key,
    value
  ]);
}

async function getSetting(key, fallback = '') {
  const row = await get('SELECT setting_value AS value FROM app_settings WHERE setting_key = ?', [key]);
  return row ? row.value : fallback;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function getGstRootPath() {
  return path.join('C:\\', 'GST Application');
}

function ensureGstDirectories() {
  const rootPath = getGstRootPath();
  const invoicesPath = path.join(rootPath, 'Invoices');
  const reportsPath = path.join(rootPath, 'Reports');
  const backupsPath = path.join(rootPath, 'Backups');
  fs.mkdirSync(invoicesPath, { recursive: true });
  fs.mkdirSync(reportsPath, { recursive: true });
  fs.mkdirSync(backupsPath, { recursive: true });
  return { rootPath, invoicesPath, reportsPath, backupsPath };
}

function ensureUniqueFilePath(folderPath, baseName, extension) {
  let filePath = path.join(folderPath, `${baseName}.${extension}`);
  let copyIndex = 1;
  while (fs.existsSync(filePath)) {
    filePath = path.join(folderPath, `${baseName} (${copyIndex}).${extension}`);
    copyIndex += 1;
  }
  return filePath;
}

function getAppIconPath() {
  const devPath = path.join(__dirname, 'build', 'billing.ico');
  if (fs.existsSync(devPath)) {
    return devPath;
  }
  const packagedPath = path.join(process.resourcesPath || '', 'build', 'billing.ico');
  if (fs.existsSync(packagedPath)) {
    return packagedPath;
  }
  return undefined;
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr || error.message));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function numberToWords(n) {
  const one = [
    '',
    'One',
    'Two',
    'Three',
    'Four',
    'Five',
    'Six',
    'Seven',
    'Eight',
    'Nine',
    'Ten',
    'Eleven',
    'Twelve',
    'Thirteen',
    'Fourteen',
    'Fifteen',
    'Sixteen',
    'Seventeen',
    'Eighteen',
    'Nineteen'
  ];
  const ten = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  if (n === 0) {
    return 'Zero';
  }

  function toWords(num) {
    if (num < 20) {
      return one[num];
    }
    if (num < 100) {
      return `${ten[Math.floor(num / 10)]} ${one[num % 10]}`.trim();
    }
    if (num < 1000) {
      return `${one[Math.floor(num / 100)]} Hundred ${toWords(num % 100)}`.trim();
    }
    if (num < 100000) {
      return `${toWords(Math.floor(num / 1000))} Thousand ${toWords(num % 1000)}`.trim();
    }
    if (num < 10000000) {
      return `${toWords(Math.floor(num / 100000))} Lakh ${toWords(num % 100000)}`.trim();
    }
    return `${toWords(Math.floor(num / 10000000))} Crore ${toWords(num % 10000000)}`.trim();
  }

  return toWords(n).replace(/\s+/g, ' ').trim();
}

function amountToWords(amount) {
  const rupees = Math.floor(amount);
  const paise = Math.round((amount - rupees) * 100);
  if (paise === 0) {
    return `${numberToWords(rupees)} Only`;
  }
  return `${numberToWords(rupees)} and ${numberToWords(paise)} Paise Only`;
}

async function initializeDatabase() {
  dbFilePath = path.join(app.getPath('userData'), 'gst_billing.sqlite3');
  db = new sqlite3.Database(dbFilePath);

  await run('PRAGMA foreign_keys = ON');

  await run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_name TEXT NOT NULL,
      gstin TEXT DEFAULT '',
      state TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      email TEXT DEFAULT '',
      address TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_name TEXT NOT NULL,
      hsn_sac TEXT DEFAULT '',
      unit TEXT DEFAULT 'Kgs',
      rate REAL NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      customer_gstin TEXT,
      customer_state TEXT DEFAULT '',
      customer_phone TEXT DEFAULT '',
      customer_email TEXT DEFAULT '',
      customer_address TEXT DEFAULT '',
      eway_bill_no TEXT DEFAULT '',
      delivery_note TEXT DEFAULT '',
      reference_no_date TEXT DEFAULT '',
      other_references TEXT DEFAULT '',
      buyers_order_no TEXT DEFAULT '',
      buyers_order_date TEXT DEFAULT '',
      dispatch_doc_no TEXT DEFAULT '',
      delivery_note_date TEXT DEFAULT '',
      dispatched_through TEXT DEFAULT '',
      destination TEXT DEFAULT '',
      terms_of_delivery TEXT DEFAULT '',
      bill_date TEXT NOT NULL,
      tax_mode TEXT NOT NULL,
      subtotal REAL NOT NULL,
      cgst REAL NOT NULL,
      sgst REAL NOT NULL,
      igst REAL NOT NULL,
      total REAL NOT NULL,
      created_by INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by) REFERENCES users(id)
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS bill_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      hsn_sac TEXT,
      unit TEXT DEFAULT 'Kgs',
      quantity REAL NOT NULL,
      rate REAL NOT NULL,
      tax_rate REAL NOT NULL,
      taxable_value REAL NOT NULL,
      tax_amount REAL NOT NULL,
      line_total REAL NOT NULL,
      FOREIGN KEY (bill_id) REFERENCES bills(id) ON DELETE CASCADE
    )
  `);

  await ensureColumn('users', 'email', "email TEXT DEFAULT ''");
  await ensureColumn('customers', 'state', "state TEXT DEFAULT ''");
  await ensureColumn('bills', 'customer_state', "customer_state TEXT DEFAULT ''");
  await ensureColumn('bills', 'customer_phone', "customer_phone TEXT DEFAULT ''");
  await ensureColumn('bills', 'customer_email', "customer_email TEXT DEFAULT ''");
  await ensureColumn('bills', 'customer_address', "customer_address TEXT DEFAULT ''");
  await ensureColumn('bills', 'eway_bill_no', "eway_bill_no TEXT DEFAULT ''");
  await ensureColumn('bills', 'delivery_note', "delivery_note TEXT DEFAULT ''");
  await ensureColumn('bills', 'reference_no_date', "reference_no_date TEXT DEFAULT ''");
  await ensureColumn('bills', 'other_references', "other_references TEXT DEFAULT ''");
  await ensureColumn('bills', 'buyers_order_no', "buyers_order_no TEXT DEFAULT ''");
  await ensureColumn('bills', 'buyers_order_date', "buyers_order_date TEXT DEFAULT ''");
  await ensureColumn('bills', 'dispatch_doc_no', "dispatch_doc_no TEXT DEFAULT ''");
  await ensureColumn('bills', 'delivery_note_date', "delivery_note_date TEXT DEFAULT ''");
  await ensureColumn('bills', 'dispatched_through', "dispatched_through TEXT DEFAULT ''");
  await ensureColumn('bills', 'destination', "destination TEXT DEFAULT ''");
  await ensureColumn('bills', 'terms_of_delivery', "terms_of_delivery TEXT DEFAULT ''");
  await ensureColumn('products', 'unit', "unit TEXT DEFAULT 'Kgs'");
  await ensureColumn('bill_items', 'unit', "unit TEXT DEFAULT 'Kgs'");

  const adminUser = await get('SELECT id FROM users WHERE username = ?', ['admin']);
  if (!adminUser) {
    await run(
      'INSERT INTO users (username, password_hash, full_name, email) VALUES (?, ?, ?, ?)',
      ['admin', hashPassword('admin123'), 'Administrator', 'admin@example.com']
    );
  }

  await ensureSetting('profile_name', 'MARGAZHI TEX');
  await ensureSetting('profile_email', 'company@example.com');
  await ensureSetting('profile_gstin', '33DTEPR0721R1ZC');
  await ensureSetting('profile_phone', '');
  await ensureSetting('profile_state', '');
  await ensureSetting('profile_state_code', '');
  await ensureSetting('profile_address', '');
  await ensureSetting('profile_bank_name', '');
  await ensureSetting('profile_account_no', '');
  await ensureSetting('profile_branch_name', '');
  await ensureSetting('profile_ifsc', '');
  await ensureSetting(
    'profile_declaration',
    'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'
  );
  await ensureSetting('profile_signatory', 'Authorised Signatory');
  await ensureSetting('default_tax_rate', '12');
  await ensureSetting('invoice_prefix', 'GST');
  await ensureSetting('invoice_start_value', '1');
  await ensureSetting('composition_valid_days', '30');
  await ensureSetting('backup_last_at', '');
  await ensureSetting('backup_smtp_app_password', '');

  await run(
    "UPDATE app_settings SET setting_value = 'MARGAZHI TEX' WHERE setting_key = 'profile_name' AND (setting_value IS NULL OR TRIM(setting_value) = '' OR setting_value = 'My GST Company')"
  );
  await run(
    "UPDATE app_settings SET setting_value = '33DTEPR0721R1ZC' WHERE setting_key = 'profile_gstin' AND (setting_value IS NULL OR TRIM(setting_value) = '')"
  );
  await run(
    "UPDATE app_settings SET setting_value = 'MARGAZHI TEX' WHERE setting_key = 'profile_name'"
  );
  await run(
    "UPDATE app_settings SET setting_value = '33DTEPR0721R1ZC' WHERE setting_key = 'profile_gstin'"
  );
}

function escapeCsv(value) {
  const text = String(value ?? '');
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

async function getNextInvoiceNumber() {
  const configuredPrefix = String(await getSetting('invoice_prefix', 'GST'))
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '')
    .toUpperCase();
  const cleanPrefix = configuredPrefix || 'GST';
  const prefix = cleanPrefix;
  const configuredStartValue = Number(await getSetting('invoice_start_value', '1'));
  const startValue = Number.isInteger(configuredStartValue) && configuredStartValue > 0
    ? configuredStartValue
    : 1;
  const rows = await all(
    'SELECT invoice_no AS invoiceNo FROM bills WHERE invoice_no LIKE ?',
    [`${prefix}-%`]
  );
  const maxExistingValue = rows.reduce((maxValue, row) => {
    const invoiceNo = String(row?.invoiceNo || '');
    if (!invoiceNo.startsWith(`${prefix}-`)) {
      return maxValue;
    }

    const suffix = invoiceNo.slice(prefix.length + 1);
    if (!/^\d+$/.test(suffix)) {
      return maxValue;
    }

    const numericValue = Number(suffix);
    return Number.isFinite(numericValue) ? Math.max(maxValue, numericValue) : maxValue;
  }, 0);
  const nextValue = Math.max(startValue, maxExistingValue + 1);
  const sequence = String(nextValue).padStart(Math.max(3, String(nextValue).length), '0');
  return `${prefix}-${sequence}`;
}
async function fetchInvoiceData(billId) {
  const bill = await get(
    `
      SELECT
        b.id,
        b.invoice_no AS invoiceNo,
        b.customer_name AS customerName,
        b.customer_gstin AS customerGstin,
        b.customer_state AS customerState,
        b.customer_phone AS customerPhone,
        b.customer_email AS customerEmail,
        b.customer_address AS customerAddress,
        b.eway_bill_no AS eWayBillNo,
        b.delivery_note AS deliveryNote,
        b.reference_no_date AS referenceNoDate,
        b.other_references AS otherReferences,
        b.buyers_order_no AS buyersOrderNo,
        b.buyers_order_date AS buyersOrderDate,
        b.dispatch_doc_no AS dispatchDocNo,
        b.delivery_note_date AS deliveryNoteDate,
        b.dispatched_through AS dispatchedThrough,
        b.destination AS destination,
        b.terms_of_delivery AS termsOfDelivery,
        b.bill_date AS billDate,
        b.tax_mode AS taxMode,
        b.subtotal,
        b.cgst,
        b.sgst,
        b.igst,
        b.total,
        u.full_name AS createdBy
      FROM bills b
      JOIN users u ON u.id = b.created_by
      WHERE b.id = ?
    `,
    [billId]
  );

  if (!bill) {
    return null;
  }

  const items = await all(
    `
      SELECT
        description,
        hsn_sac AS hsnSac,
        unit,
        quantity,
        rate,
        tax_rate AS taxRate,
        taxable_value AS taxableValue,
        tax_amount AS taxAmount,
        line_total AS lineTotal
      FROM bill_items
      WHERE bill_id = ?
      ORDER BY id ASC
    `,
    [billId]
  );

  if (!bill.customerAddress || !bill.customerPhone || !bill.customerEmail || !bill.customerState) {
    const latestCustomer = await get(
      `
        SELECT
          gstin,
          state,
          phone,
          email,
          address
        FROM customers
        WHERE LOWER(customer_name) = LOWER(?)
        ORDER BY id DESC
        LIMIT 1
      `,
      [bill.customerName]
    );
    if (latestCustomer) {
      bill.customerGstin = bill.customerGstin || latestCustomer.gstin || '';
      bill.customerState = bill.customerState || latestCustomer.state || '';
      bill.customerPhone = bill.customerPhone || latestCustomer.phone || '';
      bill.customerEmail = bill.customerEmail || latestCustomer.email || '';
      bill.customerAddress = bill.customerAddress || latestCustomer.address || '';
    }
  }

  const profileName = await getSetting('profile_name', 'MARGAZHI TEX');
  const profileEmail = await getSetting('profile_email', 'company@example.com');
  const profileGstin = await getSetting('profile_gstin', '33DTEPR0721R1ZC');
  const profilePhone = await getSetting('profile_phone', '');
  const profileState = await getSetting('profile_state', '');
  const profileStateCode = await getSetting('profile_state_code', '');
  const profileAddress = await getSetting('profile_address', '');
  const profileBankName = await getSetting('profile_bank_name', '');
  const profileAccountNo = await getSetting('profile_account_no', '');
  const profileBranchName = await getSetting('profile_branch_name', '');
  const profileIfsc = await getSetting('profile_ifsc', '');
  const profileDeclaration = await getSetting(
    'profile_declaration',
    'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'
  );
  const profileSignatory = await getSetting('profile_signatory', 'Authorised Signatory');
  const compositionValidDays = Number(await getSetting('composition_valid_days', '30'));

  return {
    bill,
    items,
    profile: {
      name: profileName,
      email: profileEmail,
      gstin: profileGstin,
      phone: profilePhone,
      state: profileState,
      stateCode: profileStateCode,
      address: profileAddress,
      bankName: profileBankName,
      accountNo: profileAccountNo,
      branchName: profileBranchName,
      ifsc: profileIfsc,
      declaration: profileDeclaration,
      signatory: profileSignatory,
      compositionValidDays:
        Number.isInteger(compositionValidDays) && compositionValidDays > 0 ? compositionValidDays : 30
    }
  };
}

function renderInvoiceHtml(data) {
  const { bill, items, profile } = data;
  const ITEMS_PER_PAGE = 7;
  const isIntra = bill.taxMode === 'intra';
  const isInter = bill.taxMode === 'inter';
  const isComposition = bill.taxMode === 'composition';
  const totalWeight = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  const unitsInInvoice = Array.from(new Set(items.map((item) => String(item.unit || 'Kgs').trim() || 'Kgs')));
  const totalUnitLabel = unitsInInvoice.length === 1 ? unitsInInvoice[0] : 'Mixed';
  const totalTaxAmount = Number((bill.cgst + bill.sgst + bill.igst).toFixed(2));
  const roundOff = Number((bill.total - (bill.subtotal + totalTaxAmount)).toFixed(2));
  const cgstRate = bill.subtotal > 0 ? ((bill.cgst * 100) / bill.subtotal).toFixed(2) : '0.00';
  const sgstRate = bill.subtotal > 0 ? ((bill.sgst * 100) / bill.subtotal).toFixed(2) : '0.00';
  const igstRate = bill.subtotal > 0 ? ((bill.igst * 100) / bill.subtotal).toFixed(2) : '0.00';
  const compositionValidDays = Number(profile.compositionValidDays || 30);
  const validDate = new Date(`${bill.billDate}T00:00:00`);
  if (!Number.isNaN(validDate.getTime()) && compositionValidDays > 0) {
    validDate.setDate(validDate.getDate() + compositionValidDays);
  }
  const compositionValidUpto =
    !Number.isNaN(validDate.getTime()) && compositionValidDays > 0
      ? validDate.toISOString().slice(0, 10)
      : '';

  const sellerAddress = escapeHtml(profile.address || '').replace(/\n/g, '<br/>');
  const buyerAddress = escapeHtml(bill.customerAddress || '').replace(/\n/g, '<br/>');

  if (isComposition) {
    const formatDateForPrint = (dateText) => {
      const value = String(dateText || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return escapeHtml(value);
      }
      const [y, m, d] = value.split('-');
      return `${d}-${m}-${y}`;
    };

    const itemRows = items
      .map(
        (item, index) => `
          <tr>
            <td class="c">${index + 1}</td>
            <td>${escapeHtml(item.description || '')}</td>
            <td class="r">${Number(item.quantity || 0).toFixed(3)}</td>
            <td class="r">${Number(item.rate || 0).toFixed(2)}</td>
            <td class="r">${Number(item.taxableValue || 0).toFixed(2)}</td>
          </tr>
        `
      )
      .join('');

    return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="UTF-8" />
        <style>
          @page { size: A4; margin: 8mm; }
          body { font-family: Arial, sans-serif; color: #111; margin: 0; font-size: 12px; }
          .sheet { border: 1px solid #111; min-height: 270mm; padding: 10px 12px; box-sizing: border-box; }
          .title { text-align: center; font-size: 18px; font-weight: 700; text-decoration: underline; letter-spacing: 0.2px; margin: 4px 0 10px; }
          .top { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 8px; }
          .section-head { font-size: 14px; font-weight: 700; text-decoration: underline; margin-bottom: 6px; }
          .muted { font-size: 10px; }
          .bill-meta { width: 100%; border-collapse: collapse; margin-top: 8px; }
          .bill-meta th, .bill-meta td { border: 1px solid #111; padding: 4px 6px; text-align: center; font-size: 10px; }
          .bill-meta th { background: #e6e6e6; }
          .labels { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin: 8px 0 6px; }
          .label-box { background: #e6e6e6; padding: 2px 6px; font-size: 10px; font-weight: 700; text-transform: uppercase; border: 1px solid #111; }
          .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 8px; }
          .info-box { min-height: 78px; padding: 6px 0; font-size: 10px; line-height: 1.45; }
          .bank-table { width: 100%; border-collapse: collapse; }
          .bank-table td { padding: 3px 0; font-size: 10px; }
          .bank-key { font-weight: 700; width: 42%; }
          table { width: 100%; border-collapse: collapse; }
          .items th, .items td { border: 1px solid #111; padding: 3px 5px; font-size: 10px; }
          .items th { background: #e6e6e6; }
          .items th { text-transform: uppercase; }
          .c { text-align: center; }
          .r { text-align: right; }
          .totals-wrap { display: grid; grid-template-columns: 1fr 290px; }
          .thanks { border-left: 1px solid #111; border-right: 1px solid #111; border-bottom: 1px solid #111; padding: 12px 8px; text-align: center; font-style: italic; font-weight: 700; font-size: 11px; }
          .sum-table { width: 100%; border-collapse: collapse; }
          .sum-table td { border: 1px solid #111; padding: 3px 6px; font-size: 10px; font-weight: 700; }
          .terms { margin-top: 16px; font-size: 11px; line-height: 1.45; }
          .terms h4 { margin: 0 0 4px; font-size: 12px; text-decoration: underline; }
          .sign { margin-top: 42px; text-align: right; font-size: 13px; font-weight: 700; }
          .sign-gap { height: 42px; }
        </style>
      </head>
      <body>
        <div class="sheet">
          <div class="title">BILL OF SUPPLY</div>

          <div class="top">
            <div>
              <div class="section-head">${escapeHtml(profile.name || 'SHOP NAME')}</div>
              <div><strong>GSTIN:</strong> ${escapeHtml(profile.gstin || '')}</div>
              <div><strong>ADDRESS</strong></div>
              <div>${sellerAddress || '-'}</div>
              <div style="margin-top:12px;">Mobile : ${escapeHtml(profile.phone || '')}</div>
              <div>E-mail : ${escapeHtml(profile.email || '')}</div>
            </div>

            <div>
              <div class="section-head">COMPOSITION DEALER</div>
              <div class="muted">No Collection of GST Tax</div>
              <div class="muted">No Input Tax Credit Availed</div>

              <table class="bill-meta">
                <thead>
                  <tr>
                    <th>BILL NO #</th>
                    <th>DATE</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>${escapeHtml(bill.invoiceNo || '')}</td>
                    <td>${formatDateForPrint(bill.billDate || '')}</td>
                  </tr>
                  <tr>
                    <td><strong>CUSTOMER ID</strong></td>
                    <td><strong>VALID UNTIL</strong></td>
                  </tr>
                  <tr>
                    <td>${escapeHtml(String(bill.id || bill.customerName || ''))}</td>
                    <td>${formatDateForPrint(compositionValidUpto || '')}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="labels">
            <div class="label-box">Customer Info</div>
            <div class="label-box">Bank Details</div>
          </div>

          <div class="info-grid">
            <div class="info-box">
              <div><strong>Name:</strong> ${escapeHtml(bill.customerName || '')}</div>
              <div><strong>Address:</strong> ${buyerAddress || '-'}</div>
              <div><strong>Phone:</strong> ${escapeHtml(bill.customerPhone || '')}</div>
              <div><strong>GSTIN:</strong> ${escapeHtml(bill.customerGstin || '')}</div>
            </div>
            <div class="info-box">
              <table class="bank-table">
                <tr><td class="bank-key">A/C NAME</td><td>${escapeHtml(profile.bankName || '-')}</td></tr>
                <tr><td class="bank-key">A/C TYPE</td><td>${escapeHtml(profile.accountNo ? 'Current' : '-')}</td></tr>
                <tr><td class="bank-key">A/C NUMBER</td><td>${escapeHtml(profile.accountNo || '-')}</td></tr>
                <tr><td class="bank-key">IFSC CODE</td><td>${escapeHtml(profile.ifsc || '-')}</td></tr>
                <tr><td class="bank-key">BANK</td><td>${escapeHtml(profile.bankName || '-')}</td></tr>
                <tr><td class="bank-key">BRANCH</td><td>${escapeHtml(profile.branchName || '-')}</td></tr>
              </table>
            </div>
          </div>

          <table class="items">
            <thead>
              <tr>
                <th style="width:60px;">S.No.</th>
                <th>Product Description</th>
                <th style="width:70px;">Qty</th>
                <th style="width:110px;">Rate</th>
                <th style="width:140px;">Amount - ₹</th>
              </tr>
            </thead>
            <tbody>
              ${itemRows || '<tr><td class="c">1</td><td>&nbsp;</td><td></td><td></td><td></td></tr>'}
            </tbody>
          </table>

          <div class="totals-wrap">
            <div class="thanks">Thank you for your business!</div>
            <table class="sum-table">
              <tr><td>SUBTOTAL</td><td class="r">₹ ${Number(bill.subtotal || 0).toFixed(2)}</td></tr>
              <tr><td>TRADE DISCOUNT</td><td class="r">₹ 0.00</td></tr>
              <tr><td>TOTAL QUOTE</td><td class="r">₹ ${Number(bill.total || 0).toFixed(2)}</td></tr>
            </table>
          </div>

          <div class="terms">
            <h4>Terms & Conditions</h4>
            <div>Payment Through Bank Only</div>
            <div>Delivery Period Minimum ${Number(compositionValidDays || 0)} Working Days from the date of Advance and PO Copy</div>
            <div>All our products warranty for a period of 1 Year</div>
            <div>100% Billing will be done against project GSTIN of the client.</div>
          </div>

          <div class="sign">
            <div>For, ${escapeHtml(profile.name || 'SHOP NAME')}</div>
            <div class="sign-gap"></div>
            <div>Proprietor</div>
          </div>
        </div>
      </body>
    </html>
    `;
  }

  const chunks = [];
  for (let index = 0; index < items.length; index += ITEMS_PER_PAGE) {
    chunks.push(items.slice(index, index + ITEMS_PER_PAGE));
  }
  if (chunks.length === 0) {
    chunks.push([]);
  }

  const pagesHtml = chunks
    .map((pageItems, pageIndex) => {
      const itemRows = pageItems
        .map(
          (item, index) => `
      <tr class="product-row">
        <td class="c">${pageIndex * ITEMS_PER_PAGE + index + 1}</td>
        <td>${escapeHtml(item.description)}</td>
        <td class="c">${escapeHtml(item.hsnSac || '-')}</td>
        <td class="r">${Number(item.quantity).toFixed(3)}</td>
        <td class="r">${Number(item.rate).toFixed(2)}</td>
        <td class="c">${escapeHtml(item.unit || 'Kgs')}</td>
        <td class="r">${Number(item.taxableValue).toFixed(2)}</td>
      </tr>
    `
        )
        .join('');

      const emptyRows = Array.from({ length: Math.max(ITEMS_PER_PAGE - pageItems.length, 0) })
        .map(
          () => `
      <tr class="filler-row">
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
        <td>&nbsp;</td>
      </tr>
    `
        )
        .join('');

      return `
      <div class="sheet ${pageIndex < chunks.length - 1 ? 'page-break' : ''}">
        <div class="title">${escapeHtml(profile.name || 'Tax Invoice')}</div>
        <div class="subtitle">${isComposition ? 'Bill of Supply (Composition)' : 'Tax Invoice'}</div>
        ${
          isComposition
            ? `<div class="composition-note">Composition taxable person, not eligible to collect tax on supplies. ${
              compositionValidUpto ? `Valid upto: ${escapeHtml(compositionValidUpto)} (${compositionValidDays} days).` : ''
            }</div>`
            : ''
        }

        <div class="top-grid">
          <div class="cell">
            <div class="lbl">${escapeHtml(profile.name || '-')}</div>
            <div>${sellerAddress || ''}</div>
            <div><span class="lbl">GSTIN/UIN:</span> ${escapeHtml(profile.gstin || '')}</div>
            <div><span class="lbl">State Name:</span> ${escapeHtml(profile.state || '')} <span class="lbl">Code:</span> ${escapeHtml(profile.stateCode || '')}</div>
            <div><span class="lbl">Contact:</span> ${escapeHtml(profile.phone || '')}</div>
            <div><span class="lbl">E-Mail:</span> ${escapeHtml(profile.email || '')}</div>
            <div style="margin-top:4px;"><span class="lbl">Buyer (Bill to)</span></div>
            <div>${escapeHtml(bill.customerName || '')}</div>
            <div>${buyerAddress || '-'}</div>
            <div><span class="lbl">GSTIN/UIN:</span> ${escapeHtml(bill.customerGstin || '')}</div>
            <div><span class="lbl">State:</span> ${escapeHtml(bill.customerState || '')}</div>
            <div><span class="lbl">Contact:</span> ${escapeHtml(bill.customerPhone || '')}</div>
            <div><span class="lbl">E-Mail:</span> ${escapeHtml(bill.customerEmail || '')}</div>
          </div>
          <div class="meta">
            <div class="meta-row">
              <div class="meta-cell"><span class="lbl">Invoice No.</span><br/>${escapeHtml(bill.invoiceNo)}</div>
              <div class="meta-cell"><span class="lbl">Dated</span><br/>${escapeHtml(bill.billDate)}</div>
            </div>
            <div class="meta-row">
              <div class="meta-cell"><span class="lbl">e-Way Bill No.</span><br/>${escapeHtml(bill.eWayBillNo || '')}</div>
              <div class="meta-cell"><span class="lbl">Delivery Note</span><br/>${escapeHtml(bill.deliveryNote || '')}</div>
            </div>
            <div class="meta-row">
              <div class="meta-cell"><span class="lbl">Reference No. & Date</span><br/>${escapeHtml(bill.referenceNoDate || '')}</div>
              <div class="meta-cell"><span class="lbl">Other References</span><br/>${escapeHtml(bill.otherReferences || '')}</div>
            </div>
            <div class="meta-row">
              <div class="meta-cell"><span class="lbl">Buyer's Order No.</span><br/>${escapeHtml(bill.buyersOrderNo || '')}</div>
              <div class="meta-cell"><span class="lbl">Dated</span><br/>${escapeHtml(bill.buyersOrderDate || '')}</div>
            </div>
            <div class="meta-row">
              <div class="meta-cell"><span class="lbl">Dispatch Doc No.</span><br/>${escapeHtml(bill.dispatchDocNo || '')}</div>
              <div class="meta-cell"><span class="lbl">Delivery Note Date</span><br/>${escapeHtml(bill.deliveryNoteDate || '')}</div>
            </div>
            <div class="meta-row">
              <div class="meta-cell"><span class="lbl">Dispatched through</span><br/>${escapeHtml(bill.dispatchedThrough || '')}</div>
              <div class="meta-cell"><span class="lbl">Destination</span><br/>${escapeHtml(bill.destination || '')}</div>
            </div>
            <div class="meta-row">
              <div class="meta-cell" style="grid-column: 1 / span 2; min-height: 40px;"><span class="lbl">Terms of Delivery</span><br/>${escapeHtml(bill.termsOfDelivery || '')}</div>
            </div>
          </div>
        </div>

        <table class="items">
          <thead>
            <tr>
              <th style="width:5%">Sl No.</th>
              <th>Description of Goods</th>
              <th style="width:12%">HSN/SAC</th>
              <th style="width:12%">Quantity</th>
              <th style="width:10%">Rate</th>
              <th style="width:8%">per</th>
              <th style="width:14%">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${itemRows}
            ${emptyRows}
            <tr class="totals-row">
              <td colspan="3" class="r"><span class="lbl">Total</span></td>
              <td class="r"><span class="lbl">${totalWeight.toFixed(3)} ${escapeHtml(totalUnitLabel)}</span></td>
              <td></td>
              <td></td>
              <td class="r"><span class="lbl">${Number(bill.subtotal).toFixed(2)}</span></td>
            </tr>
            ${
              isComposition
                ? ''
                : `
            <tr class="totals-row">
              <td colspan="6" class="r"><span class="lbl">CGST</span></td>
              <td class="r">${Number(bill.cgst).toFixed(2)}</td>
            </tr>
            <tr class="totals-row">
              <td colspan="6" class="r"><span class="lbl">SGST</span></td>
              <td class="r">${Number(bill.sgst).toFixed(2)}</td>
            </tr>
            <tr class="totals-row">
              <td colspan="6" class="r"><span class="lbl">IGST</span></td>
              <td class="r">${Number(bill.igst).toFixed(2)}</td>
            </tr>
            `
            }
            <tr class="totals-row">
              <td colspan="6" class="r"><span class="lbl">Round Off</span></td>
              <td class="r">${roundOff.toFixed(2)}</td>
            </tr>
            <tr class="totals-row">
              <td colspan="6" class="r"><span class="lbl">Grand Total</span></td>
              <td class="r"><span class="lbl">Rs. ${Number(bill.total).toFixed(2)}</span></td>
            </tr>
          </tbody>
        </table>

        <div class="words">
          <div><span class="lbl">Amount Chargeable (in words)</span></div>
          <div>INR ${escapeHtml(amountToWords(Number(bill.total)))}</div>
        </div>

        ${
          isComposition
            ? ''
            : `<table class="tax-table">
          <thead>
            <tr>
              <th>Taxable Value</th>
              ${isIntra ? '<th>CGST Rate</th><th>CGST Amount</th><th>SGST/UTGST Rate</th><th>SGST/UTGST Amount</th>' : '<th>IGST Rate</th><th>IGST Amount</th><th></th><th></th>'}
              <th>Total Tax Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="r">${Number(bill.subtotal).toFixed(2)}</td>
              ${
                isIntra
                  ? `<td class="r">${cgstRate}%</td><td class="r">${Number(bill.cgst).toFixed(2)}</td><td class="r">${sgstRate}%</td><td class="r">${Number(bill.sgst).toFixed(2)}</td>`
                  : `<td class="r">${isInter ? igstRate : '0.00'}%</td><td class="r">${Number(bill.igst).toFixed(2)}</td><td></td><td></td>`
              }
              <td class="r">${totalTaxAmount.toFixed(2)}</td>
            </tr>
            <tr>
              <td class="r"><span class="lbl">${Number(bill.subtotal).toFixed(2)}</span></td>
              ${
                isIntra
                  ? `<td></td><td class="r"><span class="lbl">${Number(bill.cgst).toFixed(2)}</span></td><td></td><td class="r"><span class="lbl">${Number(bill.sgst).toFixed(2)}</span></td>`
                  : `<td></td><td class="r"><span class="lbl">${Number(bill.igst).toFixed(2)}</span></td><td></td><td></td>`
              }
              <td class="r"><span class="lbl">${totalTaxAmount.toFixed(2)}</span></td>
            </tr>
          </tbody>
        </table>

        <div class="words">
          <div><span class="lbl">Tax Amount (in words):</span> INR ${escapeHtml(amountToWords(totalTaxAmount))}</div>
        </div>`
        }

        <div class="bottom-grid">
          <div class="bottom-cell">
            <div class="lbl">Declaration</div>
            <div style="margin-top: 6px;">${escapeHtml(profile.declaration || '').replace(/\n/g, '<br/>')}</div>
          </div>
          <div class="bottom-cell">
            <div class="lbl">Company's Bank Details</div>
            <div style="margin-top:6px;"><span class="lbl">Bank Name:</span> ${escapeHtml(profile.bankName || '-')}</div>
            <div><span class="lbl">A/c No:</span> ${escapeHtml(profile.accountNo || '-')}</div>
            <div><span class="lbl">Branch & IFSC Code:</span> ${escapeHtml(profile.branchName || '-')} ${escapeHtml(profile.ifsc || '-')}</div>
            <div class="sign-block">
              <div>for ${escapeHtml(profile.name || '-')}</div>
              <div style="height:38px;"></div>
              <div>${escapeHtml(profile.signatory || 'Authorised Signatory')}</div>
            </div>
          </div>
        </div>

        <div class="foot">This is a Computer Generated Invoice</div>
        <div class="page-no"> Page ${pageIndex + 1} of ${chunks.length}</div>
      </div>
      `;
    })
    .join('');

  return `
  <!DOCTYPE html>
  <html>
    <head>
      <meta charset="UTF-8" />
      <style>
        @page { size: A4; margin: 8mm; }
        body { font-family: Arial, sans-serif; font-size: 10px; color: #111; margin: 0; }
        .sheet { min-height: 270mm; border: 1px solid #111; box-sizing: border-box; position: relative; padding-bottom: 14px; page-break-inside: avoid; break-inside: avoid-page; }
        .sheet.page-break { page-break-after: always; }
        .title { text-align: center; font-size: 20px; font-weight: 700; padding: 6px 0 4px; }
        .subtitle { text-align: center; font-size: 14px; font-weight: 700; border-top: 1px solid #111; border-bottom: 1px solid #111; padding: 3px 0; }
        .composition-note { border-bottom: 1px solid #111; padding: 4px 6px; font-size: 10px; font-weight: 700; }
        .top-grid { display: grid; grid-template-columns: 1fr 1fr; }
        .cell { border-right: 1px solid #111; border-bottom: 1px solid #111; padding: 6px; min-height: 64px; }
        .cell:last-child { border-right: 0; }
        .meta { border-bottom: 1px solid #111; }
        .meta-row { display: grid; grid-template-columns: 1fr 1fr; }
        .meta-cell { border-right: 1px solid #111; border-bottom: 1px solid #111; padding: 4px 6px; min-height: 26px; }
        .meta-cell:last-child { border-right: 0; }
        .muted { color: #333; }
        .lbl { font-weight: 700; }
        table { width: 100%; border-collapse: collapse; }
        .items th, .items td { border: 1px solid #111; padding: 4px; }
        .items th { font-size: 10px; }
        .items td { height: 22px; }
        .items, .words, .tax-table, .bottom-grid, .foot { page-break-inside: avoid; break-inside: avoid; }
        .items tbody .product-row td,
        .items tbody .filler-row td { border-top: 0; border-bottom: 0; }
        .items tbody .totals-row td { border-top: 1px solid #111; border-bottom: 1px solid #111; }
        .c { text-align: center; }
        .r { text-align: right; }
        .words { border-top: 1px solid #111; border-bottom: 1px solid #111; padding: 5px 6px; }
        .tax-table th, .tax-table td { border: 1px solid #111; padding: 4px; font-size: 10px; }
        .bottom-grid { display: grid; grid-template-columns: 1fr 1fr; border-top: 1px solid #111; }
        .bottom-cell { min-height: 130px; padding: 6px; border-right: 1px solid #111; }
        .bottom-cell:last-child { border-right: 0; }
        .sign-block { margin-top: 34px; text-align: right; }
        .foot { text-align: center; border-top: 1px solid #111; padding: 5px; }
        .page-no { position: absolute; right: 6px; bottom: 4px; font-size: 10px; text-align: right; }
      </style>
    </head>
    <body>
      ${pagesHtml}
    </body>
  </html>
  `;
}

function createWindow() {
  const iconPath = getAppIconPath();
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1080,
    minHeight: 700,
    title: 'GST Billing Application',
    icon: iconPath,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.removeMenu();
  win.maximize();
  win.loadFile('index.html');
}

ipcMain.handle('auth:login', async (_event, payload) => {
  const username = String(payload?.username || '').trim();
  const password = String(payload?.password || '');

  if (!username || !password) {
    return { success: false, message: 'Username and password are required.' };
  }

  const user = await get(
    'SELECT id, username, full_name AS fullName, email, password_hash AS passwordHash FROM users WHERE username = ?',
    [username]
  );

  if (!user) {
    return { success: false, message: 'Invalid credentials.' };
  }

  const currentHash = hashPassword(password);
  let valid = user.passwordHash === currentHash;

  if (!valid) {
    for (const legacySalt of LEGACY_PASSWORD_SALTS) {
      if (user.passwordHash === hashPasswordWithSalt(password, legacySalt)) {
        valid = true;
        break;
      }
    }
  }

  if (!valid) {
    return { success: false, message: 'Invalid credentials.' };
  }

  if (user.passwordHash !== currentHash) {
    await run('UPDATE users SET password_hash = ? WHERE id = ?', [currentHash, user.id]);
  }

  return {
    success: true,
    user: {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      email: user.email
    }
  };
});

ipcMain.handle('auth:change-password', async (_event, payload) => {
  const userId = Number(payload?.userId || 0);
  const newPassword = String(payload?.newPassword || '');

  if (!userId || newPassword.length < 6) {
    return { success: false, message: 'Password must be at least 6 characters.' };
  }

  await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPassword), userId]);
  return { success: true };
});

ipcMain.handle('customer:add', async (_event, payload) => {
  const customerName = String(payload?.customerName || '').trim();
  const gstin = String(payload?.gstin || '').trim();
  const state = String(payload?.state || '').trim();
  const phone = String(payload?.phone || '').trim();
  const email = String(payload?.email || '').trim();
  const address = String(payload?.address || '').trim();

  if (!customerName) {
    return { success: false, message: 'Customer name is required.' };
  }

  await run(
    'INSERT INTO customers (customer_name, gstin, state, phone, email, address) VALUES (?, ?, ?, ?, ?, ?)',
    [customerName, gstin, state, phone, email, address]
  );
  return { success: true };
});

ipcMain.handle('customer:update', async (_event, payload) => {
  const customerId = Number(payload?.customerId || 0);
  const customerName = String(payload?.customerName || '').trim();
  const gstin = String(payload?.gstin || '').trim();
  const state = String(payload?.state || '').trim();
  const phone = String(payload?.phone || '').trim();
  const email = String(payload?.email || '').trim();
  const address = String(payload?.address || '').trim();

  if (!customerId || !customerName) {
    return { success: false, message: 'Valid customer id and name are required.' };
  }

  const result = await run(
    `
      UPDATE customers
      SET customer_name = ?, gstin = ?, state = ?, phone = ?, email = ?, address = ?
      WHERE id = ?
    `,
    [customerName, gstin, state, phone, email, address, customerId]
  );
  if (!result.changes) {
    return { success: false, message: 'Customer not found.' };
  }
  return { success: true };
});

ipcMain.handle('customer:list', async () => {
  const rows = await all(
    `
      SELECT
        id,
        customer_name AS customerName,
        gstin,
        state,
        phone,
        email,
        address
      FROM customers
      ORDER BY id DESC
    `
  );
  return { success: true, customers: rows };
});

ipcMain.handle('product:add', async (_event, payload) => {
  const productName = String(payload?.productName || '').trim();
  const hsnSac = String(payload?.hsnSac || '').trim();
  const unit = String(payload?.unit || 'Kgs').trim() || 'Kgs';
  const rate = Number(payload?.rate || 0);

  if (!productName || rate < 0) {
    return { success: false, message: 'Valid product name and rate are required.' };
  }

  await run('INSERT INTO products (product_name, hsn_sac, unit, rate) VALUES (?, ?, ?, ?)', [
    productName,
    hsnSac,
    unit,
    rate
  ]);
  return { success: true };
});

ipcMain.handle('product:update', async (_event, payload) => {
  const productId = Number(payload?.productId || 0);
  const productName = String(payload?.productName || '').trim();
  const hsnSac = String(payload?.hsnSac || '').trim();
  const unit = String(payload?.unit || 'Kgs').trim() || 'Kgs';
  const rate = Number(payload?.rate || 0);

  if (!productId || !productName || rate < 0) {
    return { success: false, message: 'Valid product id, name and rate are required.' };
  }

  const result = await run(
    `
      UPDATE products
      SET product_name = ?, hsn_sac = ?, unit = ?, rate = ?
      WHERE id = ?
    `,
    [productName, hsnSac, unit, rate, productId]
  );
  if (!result.changes) {
    return { success: false, message: 'Product not found.' };
  }
  return { success: true };
});

ipcMain.handle('product:list', async () => {
  const rows = await all(
    `
      SELECT
        id,
        product_name AS productName,
        hsn_sac AS hsnSac,
        unit,
        rate
      FROM products
      ORDER BY id DESC
    `
  );
  return { success: true, products: rows };
});

ipcMain.handle('settings:get', async () => {
  const profileName = await getSetting('profile_name', 'MARGAZHI TEX');
  const profileEmail = await getSetting('profile_email', 'company@example.com');
  const profileGstin = await getSetting('profile_gstin', '33DTEPR0721R1ZC');
  const profilePhone = await getSetting('profile_phone', '');
  const profileState = await getSetting('profile_state', '');
  const profileStateCode = await getSetting('profile_state_code', '');
  const profileAddress = await getSetting('profile_address', '');
  const profileBankName = await getSetting('profile_bank_name', '');
  const profileAccountNo = await getSetting('profile_account_no', '');
  const profileBranchName = await getSetting('profile_branch_name', '');
  const profileIfsc = await getSetting('profile_ifsc', '');
  const profileDeclaration = await getSetting(
    'profile_declaration',
    'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'
  );
  const profileSignatory = await getSetting('profile_signatory', 'Authorised Signatory');
  const defaultTaxRate = Number(await getSetting('default_tax_rate', '12'));
  const invoicePrefix = String(await getSetting('invoice_prefix', 'GST')).trim() || 'GST';
  const invoiceStartValue = Number(await getSetting('invoice_start_value', '1'));
  const compositionValidDays = Number(await getSetting('composition_valid_days', '30'));
  const backupLastAt = String(await getSetting('backup_last_at', '')).trim();

  return {
    success: true,
    settings: {
      profileName,
      profileEmail,
      profileGstin,
      profilePhone,
      profileState,
      profileStateCode,
      profileAddress,
      profileBankName,
      profileAccountNo,
      profileBranchName,
      profileIfsc,
      profileDeclaration,
      profileSignatory,
      defaultTaxRate: Number.isFinite(defaultTaxRate) ? defaultTaxRate : 12,
      invoicePrefix,
      invoiceStartValue: Number.isInteger(invoiceStartValue) && invoiceStartValue > 0 ? invoiceStartValue : 1,
      compositionValidDays:
        Number.isInteger(compositionValidDays) && compositionValidDays > 0 ? compositionValidDays : 30,
      backupLastAt
    }
  };
});

ipcMain.handle('settings:update-profile', async (_event, payload) => {
  const profileName = String(payload?.profileName || '').trim();
  const profileEmail = String(payload?.profileEmail || '').trim();
  const profileGstin = String(payload?.profileGstin || '').trim();
  const profilePhone = String(payload?.profilePhone || '').trim();
  const profileState = String(payload?.profileState || '').trim();
  const profileStateCode = String(payload?.profileStateCode || '').trim();
  const profileAddress = String(payload?.profileAddress || '').trim();
  const profileBankName = String(payload?.profileBankName || '').trim();
  const profileAccountNo = String(payload?.profileAccountNo || '').trim();
  const profileBranchName = String(payload?.profileBranchName || '').trim();
  const profileIfsc = String(payload?.profileIfsc || '').trim();
  const profileDeclaration = String(payload?.profileDeclaration || '').trim();
  const profileSignatory = String(payload?.profileSignatory || '').trim();

  if (!profileName || !profileEmail) {
    return { success: false, message: 'Name and email are required.' };
  }

  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileName,
    'profile_name'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileEmail,
    'profile_email'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileGstin,
    'profile_gstin'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profilePhone,
    'profile_phone'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileState,
    'profile_state'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileStateCode,
    'profile_state_code'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileAddress,
    'profile_address'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileBankName,
    'profile_bank_name'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileAccountNo,
    'profile_account_no'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileBranchName,
    'profile_branch_name'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileIfsc,
    'profile_ifsc'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileDeclaration,
    'profile_declaration'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    profileSignatory,
    'profile_signatory'
  ]);

  return { success: true };
});

ipcMain.handle('settings:update-tax', async (_event, payload) => {
  const defaultTaxRate = Number(payload?.defaultTaxRate || 0);
  const invoicePrefixRaw = String(payload?.invoicePrefix || '').trim();
  const invoicePrefix = invoicePrefixRaw.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase();
  const invoiceStartValue = Number(payload?.invoiceStartValue || 0);
  const compositionValidDays = Number(payload?.compositionValidDays || 0);

  if (!Number.isFinite(defaultTaxRate) || defaultTaxRate < 0 || defaultTaxRate > 50) {
    return { success: false, message: 'Default tax must be between 0 and 50.' };
  }
  if (!Number.isInteger(invoiceStartValue) || invoiceStartValue < 1) {
    return { success: false, message: 'Invoice start value must be 1 or more.' };
  }
  if (!Number.isInteger(compositionValidDays) || compositionValidDays < 1 || compositionValidDays > 3650) {
    return { success: false, message: 'Composition valid days must be between 1 and 3650.' };
  }
  if (!invoicePrefix) {
    return { success: false, message: 'Invoice prefix is required.' };
  }
  if (invoicePrefix.length > 20) {
    return { success: false, message: 'Invoice prefix must be 20 characters or less.' };
  }

  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    String(defaultTaxRate),
    'default_tax_rate'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    invoicePrefix,
    'invoice_prefix'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    String(invoiceStartValue),
    'invoice_start_value'
  ]);
  await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
    String(compositionValidDays),
    'composition_valid_days'
  ]);

  return { success: true };
});

ipcMain.handle('settings:create-backup', async () => {
  try {
    const { backupsPath, reportsPath } = ensureGstDirectories();
    const now = new Date();
    const timestamp = now
      .toISOString()
      .replace(/[-:]/g, '')
      .replace('T', '_')
      .slice(0, 15);
    const backupFolder = path.join(backupsPath, `backup_${timestamp}`);
    fs.mkdirSync(backupFolder, { recursive: true });

    if (dbFilePath && fs.existsSync(dbFilePath)) {
      fs.copyFileSync(dbFilePath, path.join(backupFolder, path.basename(dbFilePath)));
    }

    const reportFiles = fs.existsSync(reportsPath)
      ? fs.readdirSync(reportsPath).filter((fileName) => fileName.toLowerCase().endsWith('.csv'))
      : [];
    const backupReportsPath = path.join(backupFolder, 'Reports');
    fs.mkdirSync(backupReportsPath, { recursive: true });
    reportFiles.forEach((fileName) => {
      fs.copyFileSync(path.join(reportsPath, fileName), path.join(backupReportsPath, fileName));
    });

    const backupZipPath = ensureUniqueFilePath(backupsPath, `backup_${timestamp}`, 'zip');
    const escapedBackupFolder = backupFolder.replace(/'/g, "''");
    const escapedBackupZipPath = backupZipPath.replace(/'/g, "''");
    await runPowerShell(
      `Compress-Archive -Path '${escapedBackupFolder}\\*' -DestinationPath '${escapedBackupZipPath}' -Force`
    );

    const backupLastAt = new Date().toISOString();
    await run('UPDATE app_settings SET setting_value = ? WHERE setting_key = ?', [
      backupLastAt,
      'backup_last_at'
    ]);

    const profileEmail = String(await getSetting('profile_email', '')).trim();
    let mailSent = false;
    let mailMessage = '';
    if (profileEmail) {
      try {
        const escapedEmail = profileEmail.replace(/'/g, "''");
        const escapedAttachment = backupZipPath.replace(/'/g, "''");
        const appPassword = String(BACKUP_SMTP_APP_PASSWORD || '').replace(/\s+/g, '');
        const escapedAppPassword = appPassword.replace(/'/g, "''");
        const subject = `GST Backup ${timestamp}`;
        const body = `GST Application Backup created at ${backupLastAt}`;
        const escapedSubject = subject.replace(/'/g, "''");
        const escapedBody = body.replace(/'/g, "''");

        await runPowerShell(
          `$securePass = ConvertTo-SecureString '${escapedAppPassword}' -AsPlainText -Force; ` +
          `$credential = New-Object System.Management.Automation.PSCredential('${escapedEmail}', $securePass); ` +
          `Send-MailMessage -From '${escapedEmail}' -To '${escapedEmail}' -Subject '${escapedSubject}' -Body '${escapedBody}' ` +
          `-SmtpServer 'smtp.gmail.com' -Port 587 -UseSsl -Credential $credential -Attachments '${escapedAttachment}'`
        );
        mailSent = true;
        mailMessage = `Backup emailed to ${profileEmail}.`;
      } catch (mailError) {
        mailMessage = `Backup created, but email failed: Mail not sented check the internet. Contact to the Admin`;
      }
    } else {
      mailMessage = 'Backup created. Set Business Email in Settings to enable email backup.';
    }

    return {
      success: true,
      backupPath: backupFolder,
      backupZipPath,
      backupLastAt,
      mailSent,
      mailMessage
    };
  } catch (error) {
    return { success: false, message: `Backup failed: ${error.message}` };
  }
});

ipcMain.handle('bill:create', async (_event, payload) => {
  const customerName = String(payload?.customerName || '').trim();
  const customerGstin = String(payload?.customerGstin || '').trim();
  const customerState = String(payload?.customerState || '').trim();
  const customerPhone = String(payload?.customerPhone || '').trim();
  const customerEmail = String(payload?.customerEmail || '').trim();
  const customerAddress = String(payload?.customerAddress || '').trim();
  const eWayBillNo = String(payload?.eWayBillNo || '').trim();
  const deliveryNote = String(payload?.deliveryNote || '').trim();
  const referenceNoDate = String(payload?.referenceNoDate || '').trim();
  const otherReferences = String(payload?.otherReferences || '').trim();
  const buyersOrderNo = String(payload?.buyersOrderNo || '').trim();
  const buyersOrderDate = String(payload?.buyersOrderDate || '').trim();
  const dispatchDocNo = String(payload?.dispatchDocNo || '').trim();
  const deliveryNoteDate = String(payload?.deliveryNoteDate || '').trim();
  const dispatchedThrough = String(payload?.dispatchedThrough || '').trim();
  const destination = String(payload?.destination || '').trim();
  const termsOfDelivery = String(payload?.termsOfDelivery || '').trim();
  const billDate = String(payload?.billDate || '').trim();
  const taxMode =
    payload?.taxMode === 'inter'
      ? 'inter'
      : payload?.taxMode === 'none'
        ? 'none'
        : payload?.taxMode === 'composition'
          ? 'composition'
          : 'intra';
  const createdBy = Number(payload?.createdBy || 0);
  const items = Array.isArray(payload?.items) ? payload.items : [];

  if (!customerName || !billDate || !createdBy || items.length === 0) {
    return { success: false, message: 'Customer, date, and at least one item are required.' };
  }

  const normalizedItems = items
    .map((item) => {
      const quantity = Number(item.quantity || 0);
      const rate = Number(item.rate || 0);
      const taxRate = Number(item.taxRate || 0);
      const unit = String(item.unit || 'Kgs').trim() || 'Kgs';
      const taxableValue = Number((quantity * rate).toFixed(2));
      const taxAmount = Number(((taxableValue * taxRate) / 100).toFixed(2));
      const lineTotal = Number((taxableValue + taxAmount).toFixed(2));

      return {
        description: String(item.description || '').trim(),
        hsnSac: String(item.hsnSac || '').trim(),
        quantity,
        unit,
        rate,
        taxRate,
        taxableValue,
        taxAmount,
        lineTotal
      };
    })
    .filter((item) => item.description && item.quantity > 0 && item.rate >= 0);

  if (normalizedItems.length === 0) {
    return { success: false, message: 'Valid line items are required.' };
  }

  const subtotal = Number(
    normalizedItems.reduce((sum, item) => sum + item.taxableValue, 0).toFixed(2)
  );
  const totalTax = Number(
    normalizedItems.reduce((sum, item) => sum + item.taxAmount, 0).toFixed(2)
  );

  const cgst = taxMode === 'intra' ? Number((totalTax / 2).toFixed(2)) : 0;
  const sgst = taxMode === 'intra' ? Number((totalTax / 2).toFixed(2)) : 0;
  const igst = taxMode === 'inter' ? totalTax : 0;
  const total = Number((subtotal + totalTax).toFixed(2));
  const invoiceNo = await getNextInvoiceNumber();

  await run('BEGIN TRANSACTION');
  try {
    const billInsert = await run(
      `
      INSERT INTO bills (
        invoice_no,
        customer_name,
        customer_gstin,
        customer_state,
        customer_phone,
        customer_email,
        customer_address,
        eway_bill_no,
        delivery_note,
        reference_no_date,
        other_references,
        buyers_order_no,
        buyers_order_date,
        dispatch_doc_no,
        delivery_note_date,
        dispatched_through,
        destination,
        terms_of_delivery,
        bill_date,
        tax_mode,
        subtotal,
        cgst,
        sgst,
        igst,
        total,
        created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        invoiceNo,
        customerName,
        customerGstin,
        customerState,
        customerPhone,
        customerEmail,
        customerAddress,
        eWayBillNo,
        deliveryNote,
        referenceNoDate,
        otherReferences,
        buyersOrderNo,
        buyersOrderDate,
        dispatchDocNo,
        deliveryNoteDate,
        dispatchedThrough,
        destination,
        termsOfDelivery,
        billDate,
        taxMode,
        subtotal,
        cgst,
        sgst,
        igst,
        total,
        createdBy
      ]
    );

    const billId = billInsert.lastID;
    for (const item of normalizedItems) {
      await run(
        `
        INSERT INTO bill_items (
          bill_id,
          description,
          hsn_sac,
          unit,
          quantity,
          rate,
          tax_rate,
          taxable_value,
          tax_amount,
          line_total
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          billId,
          item.description,
          item.hsnSac,
          item.unit,
          item.quantity,
          item.rate,
          item.taxRate,
          item.taxableValue,
          item.taxAmount,
          item.lineTotal
        ]
      );
    }

    await run('COMMIT');
    return {
      success: true,
      invoiceNo,
      bill: {
        id: billId,
        invoiceNo,
        customerName,
        customerGstin,
        customerState,
        customerPhone,
        customerEmail,
        customerAddress,
        eWayBillNo,
        deliveryNote,
        referenceNoDate,
        otherReferences,
        buyersOrderNo,
        buyersOrderDate,
        dispatchDocNo,
        deliveryNoteDate,
        dispatchedThrough,
        destination,
        termsOfDelivery,
        billDate,
        taxMode,
        subtotal,
        cgst,
        sgst,
        igst,
        total
      }
    };
  } catch (error) {
    await run('ROLLBACK');
    return { success: false, message: `Failed to save bill: ${error.message}` };
  }
});

ipcMain.handle('bill:list', async () => {
  const rows = await all(
    `
      SELECT
        b.id,
        b.invoice_no AS invoiceNo,
        b.customer_name AS customerName,
        b.bill_date AS billDate,
        b.tax_mode AS taxMode,
        b.total,
        u.full_name AS createdBy
      FROM bills b
      JOIN users u ON u.id = b.created_by
      ORDER BY b.id DESC
      LIMIT 50
    `
  );

  return { success: true, bills: rows };
});

ipcMain.handle('bill:product-sales', async (_event, payload) => {
  const dateFrom = String(payload?.dateFrom || '').trim();
  const dateTo = String(payload?.dateTo || '').trim();

  const rows = await all(
    `
      SELECT
        bi.description AS productName,
        bi.hsn_sac AS hsnSac,
        SUM(bi.quantity) AS totalQty,
        SUM(bi.taxable_value) AS taxableValue,
        SUM(bi.tax_amount) AS taxAmount,
        SUM(bi.line_total) AS totalAmount,
        COUNT(DISTINCT bi.bill_id) AS invoiceCount
      FROM bill_items bi
      JOIN bills b ON b.id = bi.bill_id
      WHERE (? = '' OR b.bill_date >= ?)
        AND (? = '' OR b.bill_date <= ?)
      GROUP BY bi.description, bi.hsn_sac
      ORDER BY totalAmount DESC, productName ASC
    `,
    [dateFrom, dateFrom, dateTo, dateTo]
  );

  return { success: true, rows };
});

ipcMain.handle('bill:get-html', async (_event, payload) => {
  const billId = Number(payload?.billId || 0);
  if (!billId) {
    return { success: false, message: 'Invalid invoice id.' };
  }

  const data = await fetchInvoiceData(billId);
  if (!data) {
    return { success: false, message: 'Invoice not found.' };
  }

  const html = renderInvoiceHtml(data);
  return { success: true, html };
});

ipcMain.handle('bill:export-excel', async (_event, payload) => {
  const filteredBills = Array.isArray(payload?.bills) ? payload.bills : [];
  if (filteredBills.length === 0) {
    return { success: false, message: 'No invoice rows provided for export.' };
  }
  const billIds = Array.from(
    new Set(
      filteredBills
        .map((row) => Number(row?.id || 0))
        .filter((value) => Number.isFinite(value) && value > 0)
    )
  );
  if (billIds.length === 0) {
    return { success: false, message: 'No valid invoice ids found for export.' };
  }

  const dateFrom = String(payload?.dateFrom || '').trim();
  const dateTo = String(payload?.dateTo || '').trim();

  const placeholders = billIds.map(() => '?').join(',');
  const dbRows = await all(
    `
      SELECT
        b.id,
        b.invoice_no AS invoiceNo,
        b.bill_date AS billDate,
        b.customer_name AS customerName,
        b.customer_gstin AS customerGstin,
        b.customer_state AS customerState,
        b.customer_phone AS customerPhone,
        b.customer_email AS customerEmail,
        b.customer_address AS customerAddress,
        b.eway_bill_no AS eWayBillNo,
        b.delivery_note AS deliveryNote,
        b.reference_no_date AS referenceNoDate,
        b.other_references AS otherReferences,
        b.buyers_order_no AS buyersOrderNo,
        b.buyers_order_date AS buyersOrderDate,
        b.dispatch_doc_no AS dispatchDocNo,
        b.delivery_note_date AS deliveryNoteDate,
        b.dispatched_through AS dispatchedThrough,
        b.destination AS destination,
        b.terms_of_delivery AS termsOfDelivery,
        b.tax_mode AS taxMode,
        b.subtotal,
        b.cgst,
        b.sgst,
        b.igst,
        b.total,
        b.created_at AS createdAt,
        u.full_name AS createdBy
      FROM bills b
      LEFT JOIN users u ON u.id = b.created_by
      WHERE b.id IN (${placeholders})
    `,
    billIds
  );

  const rowById = new Map(dbRows.map((row) => [row.id, row]));
  const exportRows = filteredBills
    .map((sourceRow) => rowById.get(Number(sourceRow.id || 0)))
    .filter(Boolean);

  const headers = [
    'Invoice No',
    'Bill Date',
    'Customer Name',
    'Customer GSTIN',
    'Customer State',
    'Customer Phone',
    'Customer Email',
    'Customer Address',
    'E-Way Bill No',
    'Delivery Note',
    'Reference No & Date',
    'Other References',
    "Buyer's Order No",
    "Buyer's Order Date",
    'Dispatch Doc No',
    'Delivery Note Date',
    'Dispatched Through',
    'Destination',
    'Terms of Delivery',
    'Tax Mode',
    'Subtotal',
    'CGST',
    'SGST',
    'IGST',
    'Total',
    'Created By',
    'Created At'
  ];
  const csvRows = [headers.join(',')];
  exportRows.forEach((row) => {
    csvRows.push(
      [
        escapeCsv(row.invoiceNo || ''),
        escapeCsv(row.billDate || ''),
        escapeCsv(row.customerName || ''),
        escapeCsv(row.customerGstin || ''),
        escapeCsv(row.customerState || ''),
        escapeCsv(row.customerPhone || ''),
        escapeCsv(row.customerEmail || ''),
        escapeCsv(row.customerAddress || ''),
        escapeCsv(row.eWayBillNo || ''),
        escapeCsv(row.deliveryNote || ''),
        escapeCsv(row.referenceNoDate || ''),
        escapeCsv(row.otherReferences || ''),
        escapeCsv(row.buyersOrderNo || ''),
        escapeCsv(row.buyersOrderDate || ''),
        escapeCsv(row.dispatchDocNo || ''),
        escapeCsv(row.deliveryNoteDate || ''),
        escapeCsv(row.dispatchedThrough || ''),
        escapeCsv(row.destination || ''),
        escapeCsv(row.termsOfDelivery || ''),
        escapeCsv(row.taxMode || ''),
        escapeCsv(Number(row.subtotal || 0).toFixed(2)),
        escapeCsv(Number(row.cgst || 0).toFixed(2)),
        escapeCsv(Number(row.sgst || 0).toFixed(2)),
        escapeCsv(Number(row.igst || 0).toFixed(2)),
        escapeCsv(Number(row.total || 0).toFixed(2)),
        escapeCsv(row.createdBy || '')
        ,
        escapeCsv(row.createdAt || '')
      ].join(',')
    );
  });

  const fromPart = dateFrom ? dateFrom.replace(/-/g, '') : 'ALL';
  const toPart = dateTo ? dateTo.replace(/-/g, '') : 'ALL';
  const baseName = `invoices_${fromPart}_to_${toPart}`;
  const { reportsPath } = ensureGstDirectories();
  const filePath = ensureUniqueFilePath(reportsPath, baseName, 'csv');

  const csvWithBom = `\uFEFF${csvRows.join('\n')}`;
  fs.writeFileSync(filePath, csvWithBom, 'utf8');
  return { success: true, filePath };
});

ipcMain.handle('bill:export-product-sales-excel', async (_event, payload) => {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  if (rows.length === 0) {
    return { success: false, message: 'No product sales rows provided for export.' };
  }

  const dateFrom = String(payload?.dateFrom || '').trim();
  const dateTo = String(payload?.dateTo || '').trim();

  const headers = ['Product', 'HSN/SAC', 'Qty', 'Taxable Value', 'Tax Amount', 'Total Amount', 'Invoices'];
  const csvRows = [headers.join(',')];
  rows.forEach((row) => {
    csvRows.push(
      [
        escapeCsv(row.productName || ''),
        escapeCsv(row.hsnSac || ''),
        escapeCsv(Number(row.totalQty || 0).toFixed(3)),
        escapeCsv(Number(row.taxableValue || 0).toFixed(2)),
        escapeCsv(Number(row.taxAmount || 0).toFixed(2)),
        escapeCsv(Number(row.totalAmount || 0).toFixed(2)),
        escapeCsv(Number(row.invoiceCount || 0))
      ].join(',')
    );
  });

  const fromPart = dateFrom ? dateFrom.replace(/-/g, '') : 'ALL';
  const toPart = dateTo ? dateTo.replace(/-/g, '') : 'ALL';
  const baseName = `product_sales_${fromPart}_to_${toPart}`;
  const { reportsPath } = ensureGstDirectories();
  const filePath = ensureUniqueFilePath(reportsPath, baseName, 'csv');

  const csvWithBom = `\uFEFF${csvRows.join('\n')}`;
  fs.writeFileSync(filePath, csvWithBom, 'utf8');
  return { success: true, filePath };
});

ipcMain.handle('bill:download-pdf', async (_event, payload) => {
  const billId = Number(payload?.billId || 0);
  if (!billId) {
    return { success: false, message: 'Invalid invoice id.' };
  }

  const data = await fetchInvoiceData(billId);
  if (!data) {
    return { success: false, message: 'Invoice not found.' };
  }

  const html = renderInvoiceHtml(data);
  const tempWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: false } });

  try {
    await tempWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const { invoicesPath } = ensureGstDirectories();
    const safeInvoiceNo = String(data.bill.invoiceNo || 'invoice')
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      .trim();
    const baseName = safeInvoiceNo || 'invoice';
    const filePath = ensureUniqueFilePath(invoicesPath, baseName, 'pdf');

    const pdfBuffer = await tempWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.4, bottom: 0.4, left: 0.3, right: 0.3 }
    });

    fs.writeFileSync(filePath, pdfBuffer);
    return { success: true, filePath };
  } catch (error) {
    return { success: false, message: `PDF generation failed: ${error.message}` };
  } finally {
    if (!tempWindow.isDestroyed()) {
      tempWindow.close();
    }
  }
});

ipcMain.handle('bill:print-invoice', async (_event, payload) => {
  const billId = Number(payload?.billId || 0);
  if (!billId) {
    return { success: false, message: 'Invalid invoice id.' };
  }

  const data = await fetchInvoiceData(billId);
  if (!data) {
    return { success: false, message: 'Invoice not found.' };
  }

  const html = renderInvoiceHtml(data);
  const tempWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: false } });

  try {
    await tempWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    await new Promise((resolve, reject) => {
      tempWindow.webContents.print(
        {
          silent: false,
          printBackground: true
        },
        (success, failureReason) => {
          if (!success) {
            reject(new Error(failureReason || 'Print cancelled or failed.'));
            return;
          }
          resolve();
        }
      );
    });

    return { success: true };
  } catch (error) {
    return { success: false, message: `Print failed: ${error.message}` };
  } finally {
    if (!tempWindow.isDestroyed()) {
      tempWindow.close();
    }
  }
});

app.whenReady().then(async () => {
  await initializeDatabase();
  ensureGstDirectories();
  Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (db) {
    db.close();
  }
});



