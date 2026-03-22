const fs = require('fs/promises');
const path = require('path');
const { contextBridge, ipcRenderer } = require('electron');

const pagesDir = path.join(__dirname, 'pages');

async function loadPageTemplate(fileName) {
  const safeName = path.basename(String(fileName || ''));
  if (!safeName.endsWith('.html')) {
    return { success: false, message: 'Invalid template file.' };
  }

  try {
    const fullPath = path.join(pagesDir, safeName);
    const content = await fs.readFile(fullPath, 'utf8');
    return { success: true, content };
  } catch (error) {
    return { success: false, message: error.message };
  }
}

contextBridge.exposeInMainWorld('billingApi', {
  loadPageTemplate,

  login: (payload) => ipcRenderer.invoke('auth:login', payload),
  changePassword: (payload) => ipcRenderer.invoke('auth:change-password', payload),

  addCustomer: (payload) => ipcRenderer.invoke('customer:add', payload),
  updateCustomer: (payload) => ipcRenderer.invoke('customer:update', payload),
  listCustomers: () => ipcRenderer.invoke('customer:list'),

  addProduct: (payload) => ipcRenderer.invoke('product:add', payload),
  updateProduct: (payload) => ipcRenderer.invoke('product:update', payload),
  listProducts: () => ipcRenderer.invoke('product:list'),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateProfile: (payload) => ipcRenderer.invoke('settings:update-profile', payload),
  updateTax: (payload) => ipcRenderer.invoke('settings:update-tax', payload),
  createBackup: () => ipcRenderer.invoke('settings:create-backup'),

  createBill: (payload) => ipcRenderer.invoke('bill:create', payload),
  listBills: () => ipcRenderer.invoke('bill:list'),
  listProductSales: (payload) => ipcRenderer.invoke('bill:product-sales', payload),
  exportProductSalesExcel: (payload) => ipcRenderer.invoke('bill:export-product-sales-excel', payload),
  exportBillsExcel: (payload) => ipcRenderer.invoke('bill:export-excel', payload),
  getInvoiceHtml: (payload) => ipcRenderer.invoke('bill:get-html', payload),
  downloadInvoicePdf: (payload) => ipcRenderer.invoke('bill:download-pdf', payload),
  printInvoice: (payload) => ipcRenderer.invoke('bill:print-invoice', payload)
});
