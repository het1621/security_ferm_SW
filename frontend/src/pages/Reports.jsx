import FlipCard from './reports/FlipCard';
import AdvancedAnalyticsSection from './reports/AdvancedAnalyticsSection';
import { useState, useEffect } from 'react';
import DrillDownModal from '../components/DrillDownModal';
import { PieChart as PieChartIcon, TrendingUp, Printer, Calendar, FileSpreadsheet, AlertTriangle, CheckCircle, Users, Eye, EyeOff, Activity, Banknote, Receipt, Wallet, Percent } from 'lucide-react';
import api from '../services/api';
import { getApiBaseUrl } from '../utils/apiUrl';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip as RechartsTooltip, BarChart, Bar, XAxis, YAxis, CartesianGrid, LabelList } from 'recharts';
import * as XLSX from 'xlsx';
const COLORS = ['#4a90e2', '#f5a623', '#50e3c2', '#ef4444', '#8b5cf6', '#ec4899'];
const BAR_COLORS = ['#3b4d6e', '#2c7a7b', '#68b36b', '#f6ad55', '#fc8181'];

const tooltipStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.95)',
  backdropFilter: 'blur(8px)',
  border: '1px solid rgba(226, 232, 240, 0.8)',
  borderRadius: '12px',
  boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1)',
  padding: '12px',
  fontWeight: 'bold'
};

// Helper to apply styles to a range of cells
const styleRange = (ws, range, style) => {
  const [start, end] = range.split(':');
  const decode = XLSX.utils.decode_range(`${start}:${end || start}`);
  for (let R = decode.s.r; R <= decode.e.r; R++) {
    for (let C = decode.s.c; C <= decode.e.c; C++) {
      const addr = XLSX.utils.encode_cell({ r: R, c: C });
      if (!ws[addr]) ws[addr] = { t: 's', v: '' };
      ws[addr].s = style;
    }
  }
};

export default function Reports() {
  const [loading, setLoading] = useState(true);
  const [exportingSheet, setExportingSheet] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [expenseData, setExpenseData] = useState([]);
  const [plData, setPlData] = useState(null);
  const [advancedData, setAdvancedData] = useState(null);
  const [trendData, setTrendData] = useState(null);
  const [agingData, setAgingData] = useState(null);
  const [bizData, setBizData] = useState(null);
  const [costPerGuardData, setCostPerGuardData] = useState(null);
  const [tdsData, setTdsData] = useState([]);
  const [reportError, setReportError] = useState('');
  const [dateRange, setDateRange] = useState({
    from_date: '2024-08-01',
    to_date: new Date().toISOString().split('T')[0]
  });

  const [drillDownModal, setDrillDownModal] = useState({
    isOpen: false,
    title: '',
    data: [],
    columns: [],
    type: ''
  });

  const handleKpiClick = async (type) => {
    try {
      const params = new URLSearchParams();
      if (dateRange.from_date) params.append('from_date', dateRange.from_date);
      if (dateRange.to_date) params.append('to_date', dateRange.to_date);
      const queryStr = params.toString() ? `?${params.toString()}` : '';

      if (type === 'billed') {
        const res = await api.get(`/reports/drilldown/billed${queryStr}`);
        setDrillDownModal({
          isOpen: true,
          title: 'Total Billed Details',
          type: 'billed',
          data: res.data || [],
          columns: [
            { key: 'invoice_number', label: 'Invoice #' },
            { key: 'invoice_date', label: 'Date', format: d => new Date(d).toLocaleDateString() },
            { key: 'client_name', label: 'Client' },
            { key: 'status', label: 'Status' },
            { key: 'final_amount', label: 'Amount', format: v => `₹${Number(v || 0).toLocaleString()}` }
          ]
        });
      } else if (type === 'collected') {
        const res = await api.get(`/reports/drilldown/collected${queryStr}`);
        setDrillDownModal({
          isOpen: true,
          title: 'Total Collected Details',
          type: 'collected',
          data: res.data || [],
          columns: [
            { key: 'payment_date', label: 'Date', format: d => new Date(d).toLocaleDateString() },
            { key: 'invoice_number', label: 'Invoice #' },
            { key: 'client_name', label: 'Client' },
            { key: 'payment_method', label: 'Method' },
            { key: 'amount_paid', label: 'Amount', format: v => `₹${Number(v || 0).toLocaleString()}` }
          ]
        });
      } else if (type === 'pending') {
        const res = await api.get(`/reports/drilldown/pending${queryStr}`);
        setDrillDownModal({
          isOpen: true,
          title: 'Pending Due Details',
          type: 'pending',
          data: res.data || [],
          columns: [
            { key: 'invoice_number', label: 'Invoice #' },
            { key: 'due_date', label: 'Due Date', format: d => new Date(d).toLocaleDateString() },
            { key: 'client_name', label: 'Client' },
            { key: 'final_amount', label: 'Total Amount', format: v => `₹${Number(v || 0).toLocaleString()}` },
            { key: 'payment_due', label: 'Pending Due', format: v => `₹${Number(v || 0).toLocaleString()}` }
          ]
        });
      }
    } catch (err) {
      console.error('Failed to fetch drill down data', err);
    }
  };

  const handleExpensePieClick = async (entry, index, event) => {
    // Recharts passes (entry, index, event) to Cell onClick
    const e = event || index;
    if (e && e.stopPropagation) e.stopPropagation();
    
    if (!entry || !entry.name) return;
    try {
      const params = new URLSearchParams();
      if (dateRange.from_date) params.append('from_date', dateRange.from_date);
      if (dateRange.to_date) params.append('to_date', dateRange.to_date);
      params.append('category', entry.name);
      const queryStr = `?${params.toString()}`;

      const res = await api.get(`/reports/drilldown/expenses${queryStr}`);
      setDrillDownModal({
        isOpen: true,
        title: `Expenses: ${entry.name}`,
        type: 'expenses',
        data: res.data || [],
        columns: [
          { key: 'expense_date', label: 'Date', format: d => new Date(d).toLocaleDateString() },
          { key: 'vendor_name', label: 'Vendor' },
          { key: 'description', label: 'Description' },
          { key: 'status', label: 'Status' },
          { key: 'amount', label: 'Amount', format: v => `₹${Number(v || 0).toLocaleString()}` }
        ]
      });
    } catch (err) {
      console.error('Failed to fetch expense drill down data', err);
    }
  };

  const handleRevenuePieClick = async (entry, index, event) => {
    const e = event || index;
    if (e && e.stopPropagation) e.stopPropagation();
    
    if (!entry || !entry.name) return;
    try {
      const params = new URLSearchParams();
      if (dateRange.from_date) params.append('from_date', dateRange.from_date);
      if (dateRange.to_date) params.append('to_date', dateRange.to_date);
      params.append('client_name', entry.name);
      const queryStr = `?${params.toString()}`;

      const res = await api.get(`/reports/drilldown/revenue${queryStr}`);
      setDrillDownModal({
        isOpen: true,
        title: `Revenue: ${entry.name}`,
        type: 'revenue',
        data: res.data || [],
        columns: [
          { key: 'invoice_number', label: 'Invoice #' },
          { key: 'invoice_date', label: 'Date', format: d => new Date(d).toLocaleDateString() },
          { key: 'client_name', label: 'Client' },
          { key: 'final_amount', label: 'Billed', format: v => `₹${Number(v || 0).toLocaleString()}` },
          { key: 'payment_received', label: 'Received', format: v => `₹${Number(v || 0).toLocaleString()}` }
        ]
      });
    } catch (err) {
      console.error('Failed to fetch revenue drill down data', err);
    }
  };

  const handleMonthlyChartClick = async (entry, event) => {
    // Recharts passes (state, event) to ComposedChart onClick
    if (event && event.stopPropagation) event.stopPropagation();
    else if (entry && entry.stopPropagation) entry.stopPropagation();

    if (!entry || !entry.activePayload || !entry.activePayload.length) return;
    const monthData = entry.activePayload[0].payload;
    if (!monthData || !monthData.month_num) return;
    
    try {
      const year = new Date(dateRange.from_date).getFullYear();
      const res = await api.get(`/reports/drilldown/monthly?year=${year}&month=${monthData.month_num}`);
      
      const combined = [
        ...(res.data?.billed || []),
        ...(res.data?.collected || [])
      ].sort((a, b) => new Date(b.invoice_date || b.payment_date) - new Date(a.invoice_date || a.payment_date));

      setDrillDownModal({
        isOpen: true,
        title: `Monthly Details: ${monthData.month}`,
        type: 'monthly',
        data: combined,
        columns: [
          { key: 'type', label: 'Type' },
          { key: 'invoice_number', label: 'Invoice #' },
          { key: 'client_name', label: 'Client' },
          { key: 'final_amount', label: 'Amount', format: v => `₹${Number(v || 0).toLocaleString()}` }
        ]
      });
    } catch (err) {
      console.error('Failed to fetch monthly drill down data', err);
    }
  };

  const fetchReports = async () => {
    if (isNaN(new Date(dateRange.from_date)) || isNaN(new Date(dateRange.to_date))) {
      setReportError('Invalid date range');
      return;
    }
    
    try {
      setLoading(true);
      setReportError('');
      const params = new URLSearchParams();
      if (dateRange.from_date) params.append('from_date', dateRange.from_date);
      if (dateRange.to_date) params.append('to_date', dateRange.to_date);
      const queryStr = params.toString() ? `?${params.toString()}` : '';

      const results = await Promise.allSettled([
        api.get(`/reports/expense-summary${queryStr}`),
        api.get(`/reports/profit-loss${queryStr}`),
        api.get(`/reports/tds${queryStr}`)
      ]);

      if (results[0].status === 'fulfilled') setExpenseData(results[0].value.data?.data?.by_category || []);
      else console.error('Failed to fetch expense summary', results[0].reason);

      if (results[1].status === 'fulfilled') setPlData(results[1].value.data?.data || results[1].value.data || null);
      else console.error('Failed to fetch profit-loss', results[1].reason);

      if (results[2].status === 'fulfilled' && results[2].value.data?.success) setTdsData(results[2].value.data.data);
      else console.error('Failed to fetch tds', results[2].reason);

      const advancedResults = await Promise.allSettled([
        api.get(`/reports/monthly-trend?from_date=${dateRange.from_date}&to_date=${dateRange.to_date}`),
        api.get('/reports/receivables-aging')
      ]);

      if (advancedResults[0].status === 'fulfilled' && advancedResults[0].value.data?.success) setTrendData(advancedResults[0].value.data);
      if (advancedResults[1].status === 'fulfilled' && advancedResults[1].value.data?.success) setAgingData(advancedResults[1].value.data);
      
    } catch (err) {
      console.error('Failed to fetch reports', err);
      setReportError('Failed to load reports. Please try again later.');
    } finally {
      setLoading(false);
    }
  };

  const fetchAdvancedReports = async () => {
    if (isNaN(new Date(dateRange.from_date)) || isNaN(new Date(dateRange.to_date))) return;
    
    try {
      const params = new URLSearchParams();
      if (dateRange.from_date) params.append('from_date', dateRange.from_date);
      if (dateRange.to_date) params.append('to_date', dateRange.to_date);
      const queryStr = params.toString() ? `?${params.toString()}` : '';

      const results = await Promise.allSettled([
        api.get(`/reports/advanced-metrics${queryStr}`),
        api.get(`/reports/business-analytics${queryStr}`),
        api.get(`/reports/cost-per-guard${queryStr}`)
      ]);
      
      if (results[0].status === 'fulfilled') setAdvancedData(results[0].value.data?.data || results[0].value.data || null);
      if (results[1].status === 'fulfilled' && results[1].value.data?.success) setBizData(results[1].value.data);
      if (results[2].status === 'fulfilled' && results[2].value.data?.success) setCostPerGuardData(results[2].value.data?.data || []);
    } catch (err) {
      console.error('Failed to fetch advanced reports', err);
    }
  };

  useEffect(() => {
    fetchReports();
    // Also reset advanced data so it can be refetched if toggled
    setAdvancedData(null);
    if (showAdvanced) {
      fetchAdvancedReports();
    }
  }, [dateRange.from_date, dateRange.to_date]);

  useEffect(() => {
    if (showAdvanced && !advancedData) {
      fetchAdvancedReports();
    }
  }, [showAdvanced]);

  const [pdfGenerating, setPdfGenerating] = useState(false);

  const handleExport = async () => {
    setPdfGenerating(true);
    try {
      window.print();
    } catch (err) {
      console.error('Failed to generate PDF', err);
      alert('Failed to generate PDF document');
    } finally {
      setPdfGenerating(false);
    }
  };

  const downloadRawData = async (type) => {
    try {
      const token = localStorage.getItem('token');
      const baseUrl = getApiBaseUrl();
      const url = `${baseUrl}/reports/export-excel?type=${encodeURIComponent(type)}&from_date=${encodeURIComponent(dateRange.from_date)}&to_date=${encodeURIComponent(dateRange.to_date)}`;
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const objUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `${type}_report_${dateRange.from_date}_to_${dateRange.to_date}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(objUrl);
      a.remove();
    } catch (err) {
      console.error('Excel export failed:', err);
      alert('Failed to export report');
    }
  };

  // Prepare combined Cost Breakdown data (Moved up so handleExportSheet can use it without being undefined)
  const costData = expenseData.map(d => ({
    name: d.category.replace('_', ' ').toUpperCase(),
    amount: parseFloat(d.total)
  }));
  if (plData && plData.payroll > 0) {
    costData.push({ name: 'PAYROLL', amount: parseFloat(plData.payroll) });
  }

  const handleExportSheet = async () => {
    if (!plData) return;
    setExportingSheet(true);
    try {
      const params = new URLSearchParams();
      if (dateRange.from_date) params.append('from_date', dateRange.from_date);
      if (dateRange.to_date)   params.append('to_date',   dateRange.to_date);
      const qs = params.toString() ? `?${params.toString()}` : '';

      // Fetch additional revenue details for the Revenue sheet
      const invRes = await api.get(`/reports/client-revenue${qs}`);
      const wb = XLSX.utils.book_new();

      // HEADER STYLE
      const hdrStyle = { font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 12 }, fill: { fgColor: { rgb: '1E3A5F' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true }, border: { bottom: { style: 'thin', color: { rgb: 'CCCCCC' } } } };
      const subHdrStyle = { font: { bold: true, color: { rgb: 'FFFFFF' }, sz: 11 }, fill: { fgColor: { rgb: '2C7A7B' } }, alignment: { horizontal: 'center' } };
      const greenStyle = { font: { bold: true, color: { rgb: '15803D' }, sz: 12 }, fill: { fgColor: { rgb: 'F0FDF4' } }, alignment: { horizontal: 'right' } };
      const redStyle   = { font: { bold: true, color: { rgb: 'B91C1C' }, sz: 12 }, fill: { fgColor: { rgb: 'FFF1F2' } }, alignment: { horizontal: 'right' } };
      const boldStyle  = { font: { bold: true, sz: 11 }, alignment: { horizontal: 'right' } };
      const labelStyle = { font: { bold: true, sz: 11 }, fill: { fgColor: { rgb: 'F8FAFC' } } };
      const altStyle   = { fill: { fgColor: { rgb: 'F1F5F9' } } };
      const titleStyle = { font: { bold: true, color: { rgb: '1E3A5F' }, sz: 16 }, alignment: { horizontal: 'center' } };

      // SHEET 1: SUMMARY
      const summaryRows = [
        ['FINANCIAL SUMMARY REPORT', '', ''],
        [`Period: ${dateRange.from_date}  →  ${dateRange.to_date}`, '', ''],
        ['', '', ''],
        ['METRIC', 'AMOUNT (₹)', 'NOTES'],
        ['Total Billed',   parseFloat(plData.total_billed),  'All invoices raised'],
        ['Total Collected', parseFloat(plData.revenue),      'Payments actually received'],
        ['Total Expenses', parseFloat(plData.expenses),      'Approved & paid expenses'],
        ['Total Payroll',  parseFloat(plData.payroll),       'Net salaries paid'],
        ['Total Costs',    parseFloat(plData.total_costs),   'Expenses + Payroll'],
        ['', '', ''],
        ['NET PROFIT',     parseFloat(plData.profit),        `Margin: ${plData.margin}%`],
      ];
      const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
      wsSummary['!cols'] = [{ wch: 30 }, { wch: 22 }, { wch: 30 }];
      wsSummary['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }];
      styleRange(wsSummary, 'A1:C1', titleStyle);
      styleRange(wsSummary, 'A4:C4', hdrStyle);
      styleRange(wsSummary, 'A5:C9', labelStyle);
      styleRange(wsSummary, 'B5:B9', boldStyle);
      styleRange(wsSummary, 'A11:C11', { ...greenStyle, font: { ...greenStyle.font, sz: 13 } });
      XLSX.utils.book_append_sheet(wb, wsSummary, '📊 Summary');

      // SHEET 2: REVENUE BY CLIENT
      const revData = invRes.data || [];
      const revRows = [
        ['REVENUE BY CLIENT', '', '', '', '', '', ''],
        [`Period: ${dateRange.from_date}  →  ${dateRange.to_date}`, '', '', '', '', '', ''],
        ['', '', '', '', '', '', ''],
        ['CLIENT NAME', 'CITY', 'INVOICES', 'TOTAL BILLED (₹)', 'COLLECTED (₹)', 'PENDING (₹)', 'COLLECTION RATE %'],
        ...revData.map((r) => [
          r.client_name,
          r.city || '—',
          parseInt(r.invoice_count),
          parseFloat(r.total_billed),
          parseFloat(r.total_paid),
          parseFloat(r.total_due),
          `${parseFloat(r.collection_rate).toFixed(1)}%`
        ]),
        ['', '', '', '', '', '', ''],
        ['TOTAL', '', revData.reduce((s,r)=>s+parseInt(r.invoice_count),0),
          revData.reduce((s,r)=>s+parseFloat(r.total_billed),0),
          revData.reduce((s,r)=>s+parseFloat(r.total_paid),0),
          revData.reduce((s,r)=>s+parseFloat(r.total_due),0), '']
      ];
      const wsRevenue = XLSX.utils.aoa_to_sheet(revRows);
      wsRevenue['!cols'] = [{ wch: 28 }, { wch: 18 }, { wch: 12 }, { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 18 }];
      wsRevenue['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } }];
      styleRange(wsRevenue, 'A1:G1', titleStyle);
      styleRange(wsRevenue, 'A4:G4', hdrStyle);
      revData.forEach((_, i) => {
        const row = `A${5+i}:G${5+i}`;
        styleRange(wsRevenue, row, i % 2 === 0 ? {} : altStyle);
        styleRange(wsRevenue, `D${5+i}:F${5+i}`, { ...greenStyle });
      });
      const totRow = `A${5+revData.length+1}:G${5+revData.length+1}`;
      styleRange(wsRevenue, totRow, subHdrStyle);
      XLSX.utils.book_append_sheet(wb, wsRevenue, '💰 Revenue');

      // SHEET 3: PAYROLL
      const payDetails = plData.payroll_details || [];
      const payRows = [
        ['PAYROLL DETAILS', '', ''],
        [`Period: ${dateRange.from_date}  →  ${dateRange.to_date}`, '', ''],
        ['', '', ''],
        ['EMPLOYEE NAME', 'NET SALARY (₹)', 'STATUS'],
        ...payDetails.map((p) => [
          p.name,
          parseFloat(p.amount),
          'Processed'
        ]),
        ['', '', ''],
        ['TOTAL PAYROLL', parseFloat(plData.payroll), '']
      ];
      const wsPayroll = XLSX.utils.aoa_to_sheet(payRows);
      wsPayroll['!cols'] = [{ wch: 30 }, { wch: 22 }, { wch: 16 }];
      wsPayroll['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }];
      styleRange(wsPayroll, 'A1:C1', titleStyle);
      styleRange(wsPayroll, 'A4:C4', hdrStyle);
      payDetails.forEach((_, i) => {
        styleRange(wsPayroll, `A${5+i}:C${5+i}`, i % 2 === 0 ? {} : altStyle);
        styleRange(wsPayroll, `B${5+i}`, redStyle);
      });
      styleRange(wsPayroll, `A${5+payDetails.length+1}:C${5+payDetails.length+1}`, subHdrStyle);
      XLSX.utils.book_append_sheet(wb, wsPayroll, '👥 Payroll');

      // SHEET 4: EXPENSES
      const expDetails = plData.expense_details || [];
      const expRows = [
        ['EXPENSE DETAILS', '', ''],
        [`Period: ${dateRange.from_date}  →  ${dateRange.to_date}`, '', ''],
        ['', '', ''],
        ['CATEGORY', 'AMOUNT (₹)', 'TYPE'],
        ...expDetails.map((e) => [
          e.name.replace(/_/g,' ').replace(/\b\w/g, l => l.toUpperCase()),
          parseFloat(e.amount),
          'Approved/Paid'
        ]),
        ['', '', ''],
        ['TOTAL EXPENSES', parseFloat(plData.expenses), '']
      ];
      const wsExpenses = XLSX.utils.aoa_to_sheet(expRows);
      wsExpenses['!cols'] = [{ wch: 30 }, { wch: 22 }, { wch: 18 }];
      wsExpenses['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }];
      styleRange(wsExpenses, 'A1:C1', titleStyle);
      styleRange(wsExpenses, 'A4:C4', hdrStyle);
      expDetails.forEach((_, i) => {
        styleRange(wsExpenses, `A${5+i}:C${5+i}`, i % 2 === 0 ? {} : altStyle);
        styleRange(wsExpenses, `B${5+i}`, redStyle);
      });
      styleRange(wsExpenses, `A${5+expDetails.length+1}:C${5+expDetails.length+1}`, subHdrStyle);
      XLSX.utils.book_append_sheet(wb, wsExpenses, '🧾 Expenses');

      // SHEET 5: COST BREAKDOWN
      const costRows = [
        ['COST BREAKDOWN', '', ''],
        [`Period: ${dateRange.from_date}  →  ${dateRange.to_date}`, '', ''],
        ['', '', ''],
        ['COST TYPE', 'AMOUNT (₹)', '% OF TOTAL'],
        ...costData.map(c => [
          c.name,
          c.amount,
          plData.total_costs > 0 ? `${(c.amount / plData.total_costs * 100).toFixed(1)}%` : '0%'
        ]),
        ['', '', ''],
        ['TOTAL COSTS', parseFloat(plData.total_costs), '100%']
      ];
      const wsCosts = XLSX.utils.aoa_to_sheet(costRows);
      wsCosts['!cols'] = [{ wch: 28 }, { wch: 22 }, { wch: 18 }];
      wsCosts['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }];
      styleRange(wsCosts, 'A1:C1', titleStyle);
      styleRange(wsCosts, 'A4:C4', hdrStyle);
      costData.forEach((_, i) => {
        styleRange(wsCosts, `A${5+i}:C${5+i}`, i % 2 === 0 ? {} : altStyle);
        styleRange(wsCosts, `B${5+i}`, redStyle);
      });
      styleRange(wsCosts, `A${5+costData.length+1}:C${5+costData.length+1}`, subHdrStyle);
      XLSX.utils.book_append_sheet(wb, wsCosts, '📉 Cost Breakdown');

      // WRITE FILE
      XLSX.writeFile(wb, `Business_Report_${dateRange.from_date}_to_${dateRange.to_date}.xlsx`);
    } catch (err) {
      console.error('Export sheet failed', err);
    } finally {
      setExportingSheet(false);
    }
  };

  // Revenue Mode toggle — 'collected' | 'billed'
  const [revenueMode, setRevenueMode] = useState('collected');
  const displayRevenue = plData
    ? (revenueMode === 'billed' ? parseFloat(plData.total_billed) : parseFloat(plData.revenue))
    : 0;
  const displayProfit  = plData ? displayRevenue - parseFloat(plData.total_costs) : 0;
  const displayMargin  = displayRevenue > 0 ? (displayProfit / displayRevenue * 100).toFixed(1) : '0.0';

  // Derived KPIs for the comprehensive view
  const pendingPayments = plData ? plData.total_billed - plData.revenue : 0;
  const collectionRate = plData && plData.total_billed > 0 ? ((plData.revenue / plData.total_billed) * 100).toFixed(1) : 0;

  return (
    <div className="space-y-6 animate-fade-in pb-12 relative">
      {/* Background decoration */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none no-print -z-10 rounded-[2rem]">
        <div className="absolute top-0 right-0 w-96 h-96 bg-teal-50 rounded-full blur-3xl opacity-50 transform translate-x-1/3 -translate-y-1/3"></div>
        <div className="absolute bottom-0 left-0 w-96 h-96 bg-blue-50 rounded-full blur-3xl opacity-50 transform -translate-x-1/3 translate-y-1/3"></div>
      </div>

      <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 mb-8 relative z-10 no-print">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 flex items-center gap-3">
            <Activity className="w-8 h-8 text-teal-600" />
            Financial & Analytics Reports
          </h1>
          <p className="text-slate-500 font-medium mt-1 text-sm tracking-wide">Deep insights into agency performance, margins, and payroll.</p>
        </div>
        
        <div className="flex flex-wrap items-center gap-3">
          {/* Date Filter */}
          <div className="flex items-center gap-2 bg-white p-1 rounded-xl border border-slate-200 shadow-sm">
            <div className="flex items-center gap-1.5 px-2 text-slate-500">
              <Calendar className="w-4 h-4" />
              <span className="text-sm font-bold">Filter:</span>
            </div>
            <input 
              type="date" 
              className="border-none bg-slate-50 hover:bg-slate-100 rounded-lg text-sm px-2 py-1.5 outline-none focus:ring-2 focus:ring-teal-500 text-slate-700 font-semibold cursor-pointer transition-colors"
              value={dateRange.from_date}
              onChange={(e) => setDateRange(prev => ({...prev, from_date: e.target.value}))}
            />
            <span className="text-slate-300 font-bold px-1">→</span>
            <input 
              type="date" 
              className="border-none bg-slate-50 hover:bg-slate-100 rounded-lg text-sm px-2 py-1.5 outline-none focus:ring-2 focus:ring-teal-500 text-slate-700 font-semibold cursor-pointer transition-colors"
              value={dateRange.to_date}
              onChange={(e) => setDateRange(prev => ({...prev, to_date: e.target.value}))}
            />
          </div>

          {/* Toggle Advanced */}
          <button
            onClick={() => setShowAdvanced(!showAdvanced)}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition-all shadow-sm flex items-center gap-2 border ${
              showAdvanced 
                ? 'bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100' 
                : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {showAdvanced ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
            {showAdvanced ? 'Hide Advanced' : 'Show Advanced'}
          </button>

          {/* Actions */}
          <div className="flex items-center gap-2 border-l border-slate-200 pl-3">
            <button 
              onClick={handleExport} 
              disabled={loading || pdfGenerating} 
              className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-4 py-2 rounded-xl text-sm font-bold transition-colors shadow-sm flex items-center gap-2 disabled:opacity-50"
            >
              {pdfGenerating ? (
                <><span className="w-4 h-4 border-2 border-slate-400 border-t-slate-700 rounded-full animate-spin"></span> Generating...</>
              ) : (
                <><Printer className="w-4 h-4 text-slate-500" /> Export PDF</>
              )}
            </button>
            <select 
              onChange={(e) => { if(e.target.value) downloadRawData(e.target.value); e.target.value=''; }}
              className="bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-3 py-2 rounded-xl text-sm font-bold shadow-sm outline-none cursor-pointer"
            >
              <option value="">Raw Data</option>
              <option value="invoices">Export Invoices</option>
              <option value="payroll">Export Payroll</option>
              <option value="expenses">Export Expenses</option>
            </select>
            <button
              onClick={handleExportSheet}
              disabled={loading || exportingSheet || !plData}
              className="bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white px-4 py-2 rounded-xl text-sm font-bold transition-all shadow-md shadow-emerald-900/20 flex items-center gap-2 disabled:opacity-50 active:scale-95"
            >
              {exportingSheet ? (
                <><span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin"></span>...</>
              ) : (
                <><FileSpreadsheet className="w-4 h-4" /> Export Excel</>  
              )}
            </button>
          </div>
        </div>
      </div>

      <style>{`
        @media print {
          /* Hide everything except the reports content */
          body > *:not(#root) { display: none !important; }
          .no-print, nav, aside, header, footer { display: none !important; }
          
          /* Allow the entire page to expand infinitely for printing */
          html, body, #root { 
            height: auto !important; 
            overflow: visible !important; 
            background: white !important;
          }
          
          /* Remove borders, shadows, backgrounds from the dashboard container */
          #printable-dashboard {
            border: none !important;
            box-shadow: none !important;
            background: white !important;
            padding: 0 !important;
            border-radius: 0 !important;
          }
          
          /* Flatten 3D transforms for PDF */
          .perspective-1000 { perspective: none !important; }
          .transform-style-3d { transform-style: flat !important; }
          .backface-hidden { backface-visibility: visible !important; }
          .rotate-y-180 { display: none !important; }
          
          /* Page breaks */
          .print-break-inside-avoid { break-inside: avoid; page-break-inside: avoid; }
          @page { size: A4 landscape; margin: 5mm; }
        }
        .perspective-1000 { perspective: 1000px; }
        .transform-style-3d { transform-style: preserve-3d; }
        .backface-hidden { backface-visibility: hidden; }
        .rotate-y-180 { transform: rotateY(180deg); }
      `}</style>

      {reportError ? (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-8 text-center mt-8">
          <AlertTriangle className="w-12 h-12 text-rose-500 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-rose-800 mb-2">Error Loading Reports</h2>
          <p className="text-rose-600">{reportError}</p>
          <button 
            onClick={fetchReports}
            className="mt-4 px-4 py-2 bg-rose-600 text-white rounded-lg hover:bg-rose-700 font-medium transition-colors"
          >
            Try Again
          </button>
        </div>
      ) : loading ? (
        <div className="bg-white/80 backdrop-blur-xl p-8 rounded-3xl shadow-sm border border-slate-100">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-12 gap-y-16 animate-pulse">
            <div className="space-y-8 flex flex-col justify-center px-6">
              <div className="h-8 bg-slate-200 rounded w-1/2 mb-4"></div>
              {[1, 2, 3, 4].map(i => <div key={i} className="h-12 bg-slate-100 rounded-xl w-full"></div>)}
            </div>
            <div className="flex flex-col items-center">
              <div className="h-8 bg-slate-200 rounded w-1/2 mb-8"></div>
              <div className="h-[250px] w-[250px] bg-slate-100 rounded-full"></div>
            </div>
            <div className="flex flex-col items-center w-full">
              <div className="h-8 bg-slate-200 rounded w-1/3 mb-8"></div>
              <div className="h-[300px] bg-slate-100 rounded-xl w-full"></div>
            </div>
            <div className="flex flex-col items-center w-full">
              <div className="h-8 bg-slate-200 rounded w-1/3 mb-8"></div>
              <div className="h-[300px] bg-slate-100 rounded-xl w-full"></div>
            </div>
          </div>
        </div>
      ) : (
        <div id="printable-dashboard" className="bg-white/90 backdrop-blur-2xl p-10 print:p-2 rounded-[2rem] print:rounded-none shadow-2xl print:shadow-none shadow-blue-900/5 border border-white/50 print:border-none relative overflow-hidden print:overflow-visible transition-all duration-500 hover:shadow-blue-900/10">
          
          <div className="absolute top-0 left-0 w-full h-2 bg-gradient-to-r from-blue-400 via-teal-400 to-emerald-400 no-print"></div>

          {/* Print Letterhead */}
          <div className="hidden print:flex justify-between items-end border-b-2 border-slate-200 pb-4 mb-6">
            <div>
              <h2 className="text-3xl font-black text-slate-800 tracking-tight">SECURITY AGENCY PRO</h2>
              <p className="text-slate-500 font-medium text-sm mt-1">Professional Security & Guarding Services</p>
            </div>
            <div className="text-right text-sm text-slate-600">
              <p className="font-bold">Financial Dashboard Report</p>
              <p>Generated on: {new Date().toLocaleDateString()}</p>
            </div>
          </div>

          <div className="text-center mb-14 mt-4 print:mb-8 print:hidden">
            <h1 className="text-4xl font-extrabold tracking-tight" style={{ color: '#1e3a5f' }}>Financial Dashboard</h1>
            <p className="text-slate-500 font-bold mt-3 text-lg flex items-center justify-center gap-3">
              <span className="bg-slate-100 text-slate-700 px-3 py-1 rounded-md">{dateRange.from_date}</span>
              <span className="text-slate-300">→</span> 
              <span className="bg-slate-100 text-slate-700 px-3 py-1 rounded-md">{dateRange.to_date}</span>
            </p>
          </div>

          {plData && (
            <div className="grid grid-cols-1 lg:grid-cols-2 print:grid-cols-1 gap-x-12 gap-y-16 print:gap-y-8">
              
              {/* Top Left: KPIs */}
              <div className="flex flex-col justify-center px-6 group print-break-inside-avoid">
                <div className="flex items-center justify-between mb-8">
                  <h3 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
                    <TrendingUp className="w-6 h-6 text-blue-500" /> Key Performance Indicators
                  </h3>
                  {/* Revenue Mode Toggle */}
                  <div className="no-print flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200 shadow-inner">
                    <button
                      onClick={() => setRevenueMode('collected')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all duration-300 ${
                        revenueMode === 'collected'
                          ? 'bg-white text-teal-700 shadow-md shadow-teal-900/10 scale-105'
                          : 'text-slate-400 hover:text-slate-600'
                      }`}
                    >
                      💰 Collected
                    </button>
                    <button
                      onClick={() => setRevenueMode('billed')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all duration-300 ${
                        revenueMode === 'billed'
                          ? 'bg-white text-blue-700 shadow-md shadow-blue-900/10 scale-105'
                          : 'text-slate-400 hover:text-slate-600'
                      }`}
                    >
                      📋 Billed
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Billed */}
                  <FlipCard 
                    infoTitle="Total Billed" 
                    infoText="This is the total value of all invoices generated for clients during the selected period, regardless of whether they have been paid yet."
                    infoIcon={Receipt}
                  >
                    <div 
                      onClick={() => handleKpiClick('billed')}
                      className="bg-slate-50 rounded-xl p-4 border border-slate-100 hover:bg-white hover:shadow-md transition-all h-full cursor-pointer"
                    >
                      <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Total Billed</p>
                      <p className="text-xl font-black text-blue-700">₹{plData.total_billed.toLocaleString('en-IN')}</p>
                    </div>
                  </FlipCard>

                  {/* Collected */}
                  <FlipCard 
                    infoTitle="Total Collected" 
                    infoText="This represents the actual cash deposited in your bank from clients during the selected period. It is your realized revenue."
                    infoIcon={Banknote}
                  >
                    <div 
                      onClick={() => handleKpiClick('collected')}
                      className="bg-slate-50 rounded-xl p-4 border border-slate-100 hover:bg-white hover:shadow-md transition-all h-full cursor-pointer"
                    >
                      <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Total Collected</p>
                      <p className="text-xl font-black text-teal-700">₹{plData.revenue.toLocaleString('en-IN')}</p>
                    </div>
                  </FlipCard>

                  {/* Pending Payments */}
                  <FlipCard 
                    infoTitle="Pending Due" 
                    infoText="The difference between what was billed and what was collected. This is the outstanding cash clients still owe you for this period."
                    infoIcon={Wallet}
                  >
                    <div 
                      onClick={() => handleKpiClick('pending')}
                      className="bg-amber-50/50 rounded-xl p-4 border border-amber-100 hover:bg-white hover:shadow-md transition-all h-full cursor-pointer"
                    >
                      <p className="text-xs font-bold text-amber-600/70 uppercase tracking-wider mb-1">Pending Due</p>
                      <p className="text-xl font-black text-amber-700">₹{pendingPayments.toLocaleString('en-IN')}</p>
                    </div>
                  </FlipCard>

                  {/* Collection Rate */}
                  <FlipCard 
                    infoTitle="Collection Rate" 
                    infoText="The percentage of your total billed amount that has been successfully collected. A healthy business targets 90%+."
                    infoIcon={Percent}
                  >
                    <div className="bg-slate-50 rounded-xl p-4 border border-slate-100 hover:bg-white hover:shadow-md transition-all flex justify-between items-center h-full">
                      <div>
                        <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Collection Rate</p>
                        <p className="text-xl font-black text-slate-700">{collectionRate}%</p>
                      </div>
                      {collectionRate > 85 ? <CheckCircle className="w-6 h-6 text-emerald-500 opacity-50" /> : <AlertTriangle className="w-6 h-6 text-amber-500 opacity-50" />}
                    </div>
                  </FlipCard>

                  {/* Net Profit */}
                  <FlipCard 
                    containerClassName="col-span-1 md:col-span-2 print:col-span-full"
                    infoTitle="Net Profit" 
                    infoText="This is your final profit margin after deducting all operational costs, payroll, and taxes. A negative number indicates a loss."
                    infoIcon={TrendingUp}
                  >
                    <div className={`rounded-xl p-5 border shadow-sm transition-all h-full flex flex-col justify-center ${displayProfit >= 0 ? 'bg-gradient-to-r from-emerald-50 to-teal-50 border-emerald-200' : 'bg-gradient-to-r from-red-50 to-rose-50 border-red-200'}`}>
                      <div className="flex justify-between items-center mb-1">
                        <p className={`text-xs font-bold uppercase tracking-wider ${displayProfit >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                          Net Profit <span className="text-[10px] opacity-70 ml-1">(based on {revenueMode})</span>
                        </p>
                        <span className={`text-sm font-bold px-2 py-0.5 rounded-full ${displayProfit >= 0 ? 'bg-emerald-200 text-emerald-800' : 'bg-red-200 text-red-800'}`}>
                          {displayMargin}% Margin
                        </span>
                      </div>
                      <p className={`text-3xl font-black ${displayProfit >= 0 ? 'text-emerald-800' : 'text-red-800'}`}>
                        {displayProfit < 0 ? '-' : ''}₹{Math.abs(displayProfit).toLocaleString('en-IN')}
                      </p>
                    </div>
                  </FlipCard>

                </div>
              </div>

              {/* Top Row: Revenue Pie Chart */}
              <FlipCard
                containerClassName="flex flex-col items-center hover:scale-[1.02] transition-transform duration-300 w-full h-full print-break-inside-avoid"
                infoTitle="Revenue by Society"
                infoText="This donut chart breaks down which clients are contributing the most to your total revenue. It helps you identify your most valuable contracts."
                infoIcon={PieChartIcon}
              >
                <h3 className="text-2xl font-bold mb-6 text-slate-800">Revenue by Society</h3>
                <ResponsiveContainer width="100%" height={320}>
                  <PieChart>
                    <Pie 
                      data={(plData.revenue_details || []).map(d => ({...d, amount: parseFloat(d.amount)}))} 
                      cx="50%" cy="50%" 
                      innerRadius={90} outerRadius={120} 
                      dataKey="amount" nameKey="name" 
                      label={({ name, percent }) => `${name} ${(percent * 100).toFixed(1)}%`}
                      labelLine={{ stroke: '#cbd5e1', strokeWidth: 1 }}
                      stroke="white"
                      strokeWidth={4}
                      isAnimationActive={true}
                      onClick={handleRevenuePieClick}
                      style={{ cursor: 'pointer' }}
                    >
                      {(plData.revenue_details || []).map((entry, index) => (
                        <Cell 
                          key={`cell-${index}`} 
                          fill={COLORS[index % COLORS.length]} 
                          className="hover:opacity-80 transition-opacity duration-300" 
                        />
                      ))}
                    </Pie>
                    <RechartsTooltip formatter={(value) => `₹${parseFloat(value).toLocaleString('en-IN')}`} contentStyle={tooltipStyle} />
                  </PieChart>
                </ResponsiveContainer>
              </FlipCard>
              {/* Bottom Left: Cost Breakdown */}
              <FlipCard
                containerClassName="flex flex-col items-center group w-full h-full print-break-inside-avoid"
                infoTitle="Cost Breakdown"
                infoText="This bar chart categorizes where your money is being spent (e.g., payroll vs operational expenses). It helps you track overheads and manage budgets."
                infoIcon={Activity}
              >
                <h3 className="text-2xl font-bold mb-4 text-slate-800">Cost Breakdown</h3>
                <div className="w-full border border-slate-200/60 rounded-xl pt-6 pr-6 pb-2 pl-2 bg-slate-50/30 group-hover:bg-white group-hover:shadow-xl transition-all duration-300">
                  <ResponsiveContainer width="100%" height={320}>
                    <BarChart data={costData} margin={{ top: 20, right: 10, left: 20, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                      <XAxis dataKey="name" tick={{ fill: '#475569', fontWeight: 500 }} axisLine={{stroke: '#cbd5e1'}} tickLine={false} />
                      <YAxis tick={{ fill: '#475569', fontWeight: 500 }} axisLine={{stroke: '#cbd5e1'}} tickLine={false} label={{ value: 'Amount (INR)', angle: -90, position: 'insideLeft', offset: -10, fill: '#64748b' }} />
                      <RechartsTooltip formatter={(value) => `₹${parseFloat(value).toLocaleString('en-IN')}`} cursor={{fill: '#f8fafc'}} contentStyle={tooltipStyle}/>
                      <Bar 
                        dataKey="amount" 
                        radius={[6, 6, 0, 0]} 
                        maxBarSize={100} 
                        isAnimationActive={true} 
                        animationDuration={1500}
                        onClick={handleExpensePieClick}
                        style={{ cursor: 'pointer' }}
                      >
                        <LabelList dataKey="amount" position="top" formatter={(value) => `₹${parseFloat(value).toLocaleString('en-IN')}`} style={{ fill: '#1e293b', fontWeight: '800' }} />
                        {costData.map((entry, index) => (
                          <Cell 
                            key={`cell-${index}`} 
                            fill={BAR_COLORS[index % BAR_COLORS.length]} 
                            className="hover:opacity-80 transition-opacity duration-300" 
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </FlipCard>
              {/* Bottom Right: Payroll Distribution */}
              <FlipCard
                containerClassName="flex flex-col items-center group w-full h-full print-break-inside-avoid"
                infoTitle="Payroll Distribution"
                infoText="This horizontal bar chart shows exactly how much is being paid out in watchmen salaries across your different client sites."
                infoIcon={Users}
              >
                <h3 className="text-2xl font-bold mb-4 text-slate-800">Payroll Distribution</h3>
                <div className="w-full border border-slate-200/60 rounded-xl pt-6 pr-6 pb-2 pl-2 bg-slate-50/30 group-hover:bg-white group-hover:shadow-xl transition-all duration-300">
                  <ResponsiveContainer width="100%" height={320}>
                    <BarChart data={(plData.payroll_details || []).map(d => ({...d, amount: parseFloat(d.amount)}))} layout="vertical" margin={{ top: 10, right: 10, left: 40, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#e2e8f0" />
                      <XAxis type="number" tick={{ fill: '#475569', fontWeight: 500 }} axisLine={{stroke: '#cbd5e1'}} tickLine={false} label={{ value: 'Amount (INR)', position: 'insideBottom', offset: -15, fill: '#64748b' }} />
                      <YAxis dataKey="name" type="category" width={100} tick={{ fill: '#334155', fontSize: 13, fontWeight: 500 }} axisLine={{stroke: '#cbd5e1'}} tickLine={false} />
                      <RechartsTooltip formatter={(value) => `₹${parseFloat(value).toLocaleString('en-IN')}`} cursor={{fill: '#f8fafc'}} contentStyle={tooltipStyle}/>
                      <Bar dataKey="amount" fill="url(#colorTeal)" barSize={35} radius={[0, 6, 6, 0]} isAnimationActive={true} animationDuration={1500}>
                        {/* Define subtle gradient for the horizontal bars */}
                        <defs>
                          <linearGradient id="colorTeal" x1="0" y1="0" x2="1" y2="0">
                            <stop offset="0%" stopColor="#4fd1c5" stopOpacity={1}/>
                            <stop offset="100%" stopColor="#319795" stopOpacity={1}/>
                          </linearGradient>
                        </defs>
                        {(plData.payroll_details || []).map((entry, index) => (
                          <Cell key={`cell-${index}`} className="hover:opacity-80 transition-opacity duration-300 cursor-pointer" />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </FlipCard>

            </div>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          ADVANCED ANALYTICS SECTION (below the printable dashboard)
          ════════════════════════════════════════════════════════════ */}
      <AdvancedAnalyticsSection
        plData={plData}
        advancedData={advancedData}
        showAdvanced={showAdvanced}
        displayMargin={displayMargin}
        trendData={trendData}
        agingData={agingData}
        bizData={bizData}
        costPerGuardData={costPerGuardData}
        tdsData={tdsData}
        tooltipStyle={tooltipStyle}
        handleMonthlyChartClick={handleMonthlyChartClick}
      />
      <DrillDownModal
        isOpen={drillDownModal.isOpen}
        onClose={() => setDrillDownModal(prev => ({ ...prev, isOpen: false }))}
        title={drillDownModal.title}
        data={drillDownModal.data}
        columns={drillDownModal.columns}
        type={drillDownModal.type}
      />
    </div>
  );
}
