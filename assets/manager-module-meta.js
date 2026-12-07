/** @returns {boolean} Whether the current account can open Codex Operations. */
function canViewCodexOperations() {
    if (nativeAuthSessionActive || getCodexOpsCurrentUserKey() !== 'dylan_collyge') return false;
    if (!codexOpsState.capabilitiesLoaded && !codexOpsState.capabilitiesLoading) loadCodexOpsCapabilities(false).catch(() => {});
    const capabilities = codexOpsState.capabilities;
    return !!(capabilities && capabilities.canView === true && capabilities.submissionEnabled === true);
}

/** @param {string} tab Requested module. @returns {object} Manager module label, description and icon. */
function getManagerModuleMeta(tab = activeHomeTab) {
    const safeTab = String(tab || '').trim().toLowerCase();
    const workflow = bloomscapesWorkflowTab(safeTab);
    if (workflow) return {label:workflow.label,description:'Farm '+getBloomscapesFarm()+' work',icon:'ph-plant'};
    if (safeTab === MANAGER_APPROVAL_HOME_VIEW) return { label: 'Approval', description: 'Open Shear and NCR approval work.', icon: 'ph-seal-check' };
    if (safeTab === MANAGER_RUNTIME_WATCHDOG_VIEW) return { label: 'WATCHDOG MONITOR', description: 'Review runtime incidents and role parity.', icon: 'ph-shield-warning' };
    if (safeTab === 'moves') return { label: 'Move', description: 'Build location-code move sessions from Drive Mode rows.', icon: 'ph-map-pin-line' };
    if (safeTab === APP_SEASON_SETTINGS_VIEW) return { label: 'Season', description: 'Set the current and next sales season logic.', icon: 'ph-calendar-check' };
    if (safeTab === AV_BLANKS_PHOTO_BYPASS_SETTINGS_VIEW) return { label: 'AV Note Users', description: 'Choose who can enter Season Sales Notes and finish AV Blanks without photo/spec.', icon: 'ph-note-pencil' };
    if (safeTab === ITEM_INQUIRY_COVERAGE_SETTINGS_VIEW) return { label: 'Inquiry Coverage', description: 'Mark Sharon Here or Gone and automatically copy Sunday while Sharon is away.', icon: 'ph-users-three' };
    if (safeTab === INVENTORY_TRANSACTION_HISTORY_VIEW) return { label: 'Transaction History', description: 'Look up who made QTY, Transfer, and Reclass changes.', icon: 'ph-clock-counter-clockwise' };
    if (safeTab === MANAGER_TRANSACTIONS_KEYED_VIEW) return { label: 'Transactions Keyed', description: 'Compare keyed transaction counts and daily or historical shares.', icon: 'ph-table' };
    if (safeTab === MANAGER_ORDERS_VIEW) return { label: 'Orders', description: 'Open frozen order-file history and matched Drive Mode rows.', icon: 'ph-package' };
    if (safeTab === MANAGER_TABLE_MANAGEMENT_VIEW) return { label: 'Table Management', description: 'Manage authorized maintained tables and browse read-only history.', icon: 'ph-table' };
    if (safeTab === MANAGER_ASSIGNED_ITEMS_EXPORT_VIEW) return { label: 'Assigned Items', description: 'Export warehouse assigned item rows by AssignedTo.', icon: 'ph-user-list' };
    if (safeTab === MANAGER_CUSTOMER_REP_MAP_VIEW) return { label: 'Customer Assignments', description: 'Assign customer and consignee sales reps, or restore their imported assignments.', icon: 'ph-address-book' };
    if (safeTab === MANAGER_HISTORICAL_REPORT_VIEW) return { label: 'Historical Report', description: 'Search Common Name and ContSize history with selectable columns.', icon: 'ph-clock-counter-clockwise' };
    if (safeTab === MANAGER_SHORTAGE_CANCEL_VIEW) return { label: 'Shortage/Cancel', description: 'Review SOC rows where ordered and shipped quantities do not match.', icon: 'ph-warning-circle' };
    if (safeTab === MANAGER_BLOCK_CLEARING_VIEW) return { label: 'Block Clearing', description: 'Email grouped clearing instructions from Drive Mode rows.', icon: 'ph-broom' };
    if (safeTab === MANAGER_CODEX_OPERATIONS_VIEW) return { label: 'Codex Operations', description: 'Report a defect, review the repair, and approve one exact commit.', icon: 'ph-terminal-window' };
    if (safeTab === MANAGER_SALES_REPS_VIEW) return { label: 'Request History', description: 'Search assigned requests and completed history.', icon: 'ph-users-three' };
    if (safeTab === MANAGER_DELIVERY_RECOVERY_VIEW) return { label: 'Delivery Recovery', description: 'Review and retry stalled request deliveries.', icon: 'ph-lifebuoy' };
    if (safeTab === MANAGER_SEASON_PRIORITY_VIEW) return { label: 'Season Priority', description: 'Request priority 1 for selected Season Sales Notes.', icon: 'ph-list-numbers' };
    if (safeTab === MANAGER_PRODUCTION_SCHEDULE_VIEW) return { label: 'Production Schedule', description: 'Browse farm schedules and their associated tables.', icon: 'ph-calendar-dots' };
    if (safeTab === MANAGER_HR_COMMAND_VIEW) return { label: 'HR & Labor', description: 'Weekly employee labor and time off.', icon: 'ph-identification-card' };
    if (safeTab === MANAGER_COMPANY_DIRECTORY_VIEW) return { label: 'Company Directory', description: 'Manage company contacts, block capacities, and production codes.', icon: 'ph-address-book' };
    if (safeTab === 'hours') return { label: 'Labor Hours', description: 'Open the labor-hours entry form.', icon: 'ph-clock' };
    if (safeTab === 'productivity') return { label: 'Productivity', description: 'Review completed work by user and date.', icon: 'ph-chart-line-up' };
    if (safeTab === SHEAR_APPROVAL_VIEW) return { label: 'Shear Approvals', description: 'Approve explicit Add To Shear List requests before they enter Que.', icon: 'ph-scissors' };
    if (safeTab === NCR_APPROVAL_NEW_CROP_VIEW) return { label: 'NCR Approvals', description: 'Approve future season new crop release rows.', icon: 'ph-seal-check' };
    if (safeTab === NOT_ON_INVENTORY_APPROVAL_VIEW) return { label: 'Not On Inventory', description: 'Review rows flagged outside inventory.', icon: 'ph-clipboard-text' };
    return { label: getManagerApprovalTabLabel(safeTab) || 'Manager Module', description: 'Open a manager workflow.', icon: 'ph-squares-four' };
}

/** @param {object} access Manager grants. @param {Array|null} approvalTabs Eligible approvals. @param {Array|null} toolTabs Eligible tools. @returns {string} Module picker markup. */
function renderManagerModulePicker(access = getManagersToolAccess(), approvalTabs = null, toolTabs = null) {
    const options = getManagerModuleOptions(access,approvalTabs,toolTabs).filter(option=>!getManagerTableManagementKey(option.id));
    const search=normalizeSearchValue(managersSearchTerm || '');
    const cards=options.map(option=>{
        const meta=getManagerModuleMeta(option.id);
        return {...option,...meta,label:option.label || meta.label};
    }).concat(getManagerInventoryShortcuts()).filter(option=>!search || managerTextMatchesSearch([option.label,option.description,option.id]));
    if (!cards.length) {
        return '<div class="rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center text-sm font-bold text-slate-400">No manager modules match that search.</div>';
    }
    return '<div class="manager-module-grid">'+cards.map(renderManagerModuleCard).join('')+'</div>';
}

function getManagerInventoryShortcuts() {
    const tools = [];
    if (canAccessView('smart-moves')) {
        tools.push({id:'smart-sales', label:'Smart Sales', description:'Review sales opportunities.', icon:'ph-trend-up', direct:true});
        if (getRoleAccessState().isAdmin) {
            tools.push({id:'smart-moves', label:'Move Intelligence', description:'Review inventory move recommendations.', icon:'ph-arrows-left-right', direct:true});
        }
    }
    if (canAccessView('historical-requests')) {
        tools.push({id:'historical-requests', label:'Historical Requests', description:'Browse completed requests.', icon:'ph-clock-counter-clockwise', direct:true});
    }
    return tools;
}

/** @param {string} tool Manager inventory shortcut. @returns {false} Prevents the default button action. */
function openManagerInventoryShortcut(tool) {
    if (!getManagerInventoryShortcuts().some(option=>option.id===tool)) return false;
    if (tool === 'historical-requests') return switchView(tool);
    switchView('smart-moves');
    if (getCurrentVisibleViewId() === 'smart-moves') setSalesIntelligenceMode(tool === 'smart-sales' ? 'rep' : 'admin');
    return false;
}

function renderManagerModuleCard(option) {
    const label=option.label || 'Module';
    const description=option.description || 'Open a manager workflow.';
    const name=esc(label+': '+description);
    const key=option.id===MANAGER_RUNTIME_WATCHDOG_VIEW ? 'watchdog-monitor' : esc(option.id);
    const count=option.id===MANAGER_ASSIGNED_ITEMS_EXPORT_VIEW ? getManagerUnassignedItemcodes().length : 0;
    const action = option.direct ? openManagerInventoryShortcut.name : 'setHomeTab';
    const badge=count ? '<span data-manager-unassigned-badge class="rounded-full bg-amber-100 px-2 py-1 text-xs font-bold text-amber-950">'+count+' unassigned</span>' : '';
    return '<button type="button" class="manager-module-card" data-manager-module="'+key+'" title="'+name+'" aria-label="'+name+
        '" onclick="return '+action+'(\''+escJsAttrValue(option.id)+'\')">'+
        '<span class="manager-module-icon"><i class="ph-bold '+esc(option.icon || 'ph-squares-four')+'"></i></span>'+
        '<span class="manager-module-title">'+esc(label)+'</span>'+badge+'</button>';
}

/** @param {object} access Current Manager grants. @returns {object[]} Authorized Manager tools. */
function getManagerToolTabs(access = getManagersToolAccess()) {
    const tabs = [];
    if (access.canViewApproval) tabs.push({ id: MANAGER_APPROVAL_HOME_VIEW, label: 'Approval' });
    if (access.canViewMoves) tabs.push({ id: 'moves', label: 'Move' });
    if (access.canManageSeasonSettings) tabs.push({ id: APP_SEASON_SETTINGS_VIEW, label: 'Season' });
    if (access.canViewSeasonPriority) tabs.push({ id: MANAGER_SEASON_PRIORITY_VIEW, label: 'Season Priority' });
    if (globalThis.GncStagingOperations?.canViewManagerSchedule()) tabs.push({ id: MANAGER_PRODUCTION_SCHEDULE_VIEW, label: 'Production Schedule' });
    if (access.canViewHrCommand) tabs.push({ id: MANAGER_HR_COMMAND_VIEW, label: 'HR & Labor' });
    if (access.canManageCompanyDirectory) tabs.push({ id: MANAGER_COMPANY_DIRECTORY_VIEW, label: 'Company Directory' });
    if (access.canManageAvBlanksPhotoBypass) tabs.push({ id: AV_BLANKS_PHOTO_BYPASS_SETTINGS_VIEW, label: 'AV Note Users' });
    if (access.canManageItemInquiryCoverage) tabs.push({ id: ITEM_INQUIRY_COVERAGE_SETTINGS_VIEW, label: 'Inquiry Coverage' });
    if (access.canViewInventoryTransactions) tabs.push({ id: INVENTORY_TRANSACTION_HISTORY_VIEW, label: 'Transaction History' });
    if (access.canViewTransactionsKeyed) tabs.push({ id: MANAGER_TRANSACTIONS_KEYED_VIEW, label: 'Transactions Keyed' });
    if (access.canViewOrders) tabs.push({ id: MANAGER_ORDERS_VIEW, label: 'Orders' });
    if (access.canViewTableManagement) {
        tabs.push({ id: MANAGER_TABLE_MANAGEMENT_VIEW, label: 'Table Management' });
        tabs.push({ id: 'action-discrepancy', label: 'Action Discrepancy' });
    }
    if (access.canViewAssignedItemsExport) tabs.push({ id: MANAGER_ASSIGNED_ITEMS_EXPORT_VIEW, label: 'Assigned Items' });
    if (access.canManageCustomerRepMappings) tabs.push({ id: MANAGER_CUSTOMER_REP_MAP_VIEW, label: 'Customer Assignments' });
    if (access.canViewHistoricalReport) tabs.push({ id: MANAGER_HISTORICAL_REPORT_VIEW, label: 'Historical Report' });
    if (access.canViewShortageCancel) tabs.push({ id: MANAGER_SHORTAGE_CANCEL_VIEW, label: 'Shortage/Cancel' });
    if (access.canViewBlockClearing) tabs.push({ id: MANAGER_BLOCK_CLEARING_VIEW, label: 'Block Clearing' });
    if (access.canViewCodexOperations) tabs.push({ id: MANAGER_CODEX_OPERATIONS_VIEW, label: 'Codex Operations' });

    if (access.canManageDeliveryRecovery) tabs.push({ id: MANAGER_DELIVERY_RECOVERY_VIEW, label: 'Delivery Recovery' });
    if (access.canViewLaborHours) tabs.push({ id: 'hours', label: 'Labor Hours' });
    return tabs;
}
