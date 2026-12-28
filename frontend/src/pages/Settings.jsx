import { useState } from 'react';
import { Settings as SettingsIcon, Banknote, Users, Building2, Clock, Receipt } from 'lucide-react';
import SalaryStructuresTab from './settings/SalaryStructuresTab';
import TeamManagementTab from './settings/TeamManagementTab';
import AgencyProfileTab from './settings/AgencyProfileTab';
import ExpenseCategoriesTab from './settings/ExpenseCategoriesTab';
import VendorsTab from './settings/VendorsTab';
import RecurringExpensesTab from './settings/RecurringExpensesTab';
import PayrollAdjustmentsTab from './settings/PayrollAdjustmentsTab';

const TABS = [
  { id: 'salary', label: 'Salary Structures', icon: Banknote },
  { id: 'team', label: 'Team Management', icon: Users },
  { id: 'agency', label: 'Agency Profile', icon: Building2 },
  { id: 'expenses', label: 'Expense Categories', icon: Receipt },
  { id: 'vendors', label: 'Vendors', icon: Building2 },
  { id: 'recurring', label: 'Recurring Expenses', icon: Clock },
  { id: 'payroll_adj', label: 'Payroll Adjustments', icon: Banknote },
];

export default function Settings() {
  const [activeTab, setActiveTab] = useState('salary');

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <SettingsIcon className="w-6 h-6 text-teal-600" />
          Settings & Administration
        </h1>
        <p className="text-slate-500 text-sm mt-1">Manage salary structures, team accounts, and agency profile.</p>
      </div>

      <div className="flex flex-wrap gap-1 bg-slate-100 rounded-xl p-1 w-fit">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-all duration-200 ${
                isActive
                  ? 'bg-white text-teal-700 shadow-sm border border-slate-200'
                  : 'text-slate-500 hover:text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'salary' && <SalaryStructuresTab />}
      {activeTab === 'team' && <TeamManagementTab />}
      {activeTab === 'agency' && <AgencyProfileTab />}
      {activeTab === 'expenses' && <ExpenseCategoriesTab />}
      {activeTab === 'vendors' && <VendorsTab />}
      {activeTab === 'recurring' && <RecurringExpensesTab />}
      {activeTab === 'payroll_adj' && <PayrollAdjustmentsTab />}
    </div>
  );
}
