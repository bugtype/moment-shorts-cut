import {text, attrs, message, formatError, setText} from './i18n.mjs';
import {icon, esc, modalFeedbackMarkup} from './ui-format.mjs';

// Own shell feedback and modal markup, not editor state, history or media jobs.
// Callbacks keep the app's public wrappers interceptable and timers injectable.
export function createShellPresentation({query: $, queryAll, document, modal,
    openDialog, downloadSettings, downloadGraphicsText, findTools, filesBlocked = () => false, canRelink = () => false, relink, setTimer, clearTimer,
    getCharacterShortcuts = () => true, setCharacterShortcuts = () => {}}) {
    let lastSaveStatus = '', toastTimer, toastGeneration = 0, fileDialogGeneration = 0, pendingImportClose;
    let settingsNotice = 'shell.settingsNotice';
    function bindFileActions(trigger) {
        const generation = ++fileDialogGeneration;
        const importButton = $('#importProjectSettingsButton');
        const saveButton = $('#downloadProjectSettingsButton');
        const owns = () => generation === fileDialogGeneration && modal.open &&
            $('#importProjectSettingsButton') === importButton;
        const close = () => {
            if (!owns()) return;
            fileDialogGeneration++;
            modal.close();
            trigger?.focus();
        };
        importButton.onclick = () => {
            if (!owns() || filesBlocked()) return;
            pendingImportClose = close;
            $('#projectInput').click();
        };
        saveButton.onclick = () => { if (owns() && !filesBlocked()) downloadSettings(); };
        modal.onclose = () => {
            if (generation === fileDialogGeneration && !modal.open) {
                fileDialogGeneration++;
                trigger?.focus();
            }
        };
    }
    function captureImportClose() {
        const close = pendingImportClose;
        pendingImportClose = null;
        return close || (() => {});
    }
    function showProjectFiles() {
        if (filesBlocked()) return;
        openDialog(message('shell.projectFiles'), `<div class="notice"><span id="projectSettingsNotice">${text(settingsNotice)}</span></div><div class="panel-actions"><button class="button" id="downloadGraphicsTextButton">${text('shell.graphicsText')}</button>${canRelink() ? `<button class="button" id="relinkSessionMedia">${text('shell.sessionMediaTitle')}</button>` : ''}</div>`, `<div class="modal-foot project-file-actions"><button class="button" id="importProjectSettingsButton">${text('shell.importSettings')}</button><button class="button primary" id="downloadProjectSettingsButton" aria-describedby="projectSettingsNotice">${text('shell.saveSettings')}</button></div>`);
        bindFileActions($('#projectFilesButton'));
        const graphicsButton = $('#downloadGraphicsTextButton');
        const owner = fileDialogGeneration;
        graphicsButton.onclick = event => {
            if (owner === fileDialogGeneration && modal.open && $('#downloadGraphicsTextButton') === graphicsButton &&
                !filesBlocked() && !event?.isComposing && event?.keyCode !== 229) downloadGraphicsText();
        };
        const button = $('#relinkSessionMedia');
        if (canRelink() && button) button.onclick = () => {
            if (owner === fileDialogGeneration && modal.open && $('#relinkSessionMedia') === button && canRelink() && !filesBlocked()) relink();
        };
    }
    function confirmOverwrite(save) {
        if (filesBlocked() || modal.open) return;
        openDialog(message('errors.overwriteTitle'),
            `<p id="overwriteNotice" class="modal-copy">${text('errors.overwriteNotice')}</p>` +
            `<button class="button" id="backupBeforeOverwrite">${text('shell.saveSettings')}</button>`,
            `<div class="modal-foot"><button class="button" id="cancelOverwrite">${text('shell.cancel')}</button>` +
            `<button class="button primary" id="confirmOverwrite" aria-describedby="overwriteNotice">${text('errors.overwriteConfirm')}</button></div>`);
        const owner = fileDialogGeneration, confirm = $('#confirmOverwrite'), cancel = $('#cancelOverwrite');
        const owns = event => owner === fileDialogGeneration && modal.open && $('#confirmOverwrite') === confirm &&
            !event?.isComposing && event?.keyCode !== 229;
        $('#backupBeforeOverwrite').onclick = event => {
            if (owns(event) && !filesBlocked()) downloadSettings();
        };
        cancel.onclick = event => { if (owns(event)) modal.close(); };
        confirm.onclick = event => {
            if (!owns(event) || filesBlocked()) return;
            fileDialogGeneration++;
            modal.close();
            return save();
        };
        cancel.focus();
    }
    function icons(root = document) {
        queryAll('[data-icon]', root).forEach(el => {
            if (!el.querySelector('.icon'))
                el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));
        });
    }

    function showHelp() {
        const shortcutsMarkup = `<div class="modal-field"><label>` +
            `<input type="checkbox" id="characterShortcuts" aria-describedby="characterShortcutsDescription"> ` +
            `${text('shell.characterShortcuts')}</label></div>` +
            `<p class="modal-copy" id="characterShortcutsDescription">${text('shell.characterShortcutsDescription')}</p>`;
        openDialog(message('shell.helpTitle'), `<button class="button full" id="findToolsButton">${text('finder.title')}</button><ol class="guide-steps"><li>${text('shell.help1')}</li><li>${text('shell.help2')}</li><li>${text('shell.help3')}</li></ol><p class="modal-copy"><span class="keyboard-key">Space</span> ${text('shell.playPause')} &nbsp; <span class="keyboard-key">Ctrl Z</span> ${text('shell.undo')} &nbsp; <span class="keyboard-key">Ctrl/Cmd S</span> ${text('errors.saveInBrowser')} &nbsp; <span class="keyboard-key">, / .</span> ${text('shell.stepOutput')} &nbsp; <span class="keyboard-key">[ / ]</span> ${text('shell.cutNavigation')} &nbsp; <span class="keyboard-key">Shift</span> ${text('shell.axisDrag')}</p>${shortcutsMarkup}<div class="notice">${text('shell.settingsNotice')}</div>`, `<div class="modal-foot"><button class="button" id="importProjectSettingsButton">${text('shell.importSettings')}</button><button class="button" id="downloadProjectSettingsButton">${text('shell.saveSettings')}</button></div>`);
        bindFileActions($('#helpButton'));
        const finder = $('#findToolsButton'), owner = fileDialogGeneration;
        const shortcuts = $('#characterShortcuts');
        shortcuts.checked = getCharacterShortcuts();
        shortcuts.onchange = event => {
            if (owner === fileDialogGeneration && modal.open && $('#characterShortcuts') === shortcuts &&
                !event?.isComposing && event?.keyCode !== 229) setCharacterShortcuts(shortcuts.checked);
        };
        finder.onclick = event => {
            if (owner === fileDialogGeneration && modal.open && $('#findToolsButton') === finder &&
                !event?.isComposing && event?.keyCode !== 229) findTools?.();
        };
    }
    function clearFeedback(node) {
        node.removeAttribute('data-i18n');
        node.removeAttribute('data-i18n-params');
        node.textContent = '';
    }
    function toast(message) {
        const global = $('#toast'), local = modal.open ? $('#modalFeedback') : null;
        const node = local || global, generation = ++toastGeneration;
        // showModal makes the global live region inert. Use its already-mounted
        // dialog counterpart, without moving focus or exposing duplicate text.
        if (local) {
            global.classList.remove('visible');
            clearFeedback(global);
        }
        if (message?.messageKey) setText(node, message.messageKey, message.messageParams);
        else {
            node.removeAttribute('data-i18n');
            node.removeAttribute('data-i18n-params');
            node.textContent = formatError(message);
        }
        if (!local) global.classList.add('visible');
        clearTimer(toastTimer);
        toastTimer = setTimer(() => {
            if (generation !== toastGeneration) return;
            if (local) clearFeedback(local);
            else global.classList.remove('visible');
        }, 5000);
    }
    function saveStatus(text, ok = true) {
        const status = $('#saveStatus');
        if (!ok || text?.messageKey === 'errors.saving') {
            // A five-second success toast may outlive the very next edit.
            for (const node of [$('#toast'), $('#modalFeedback')]) {
                if (node?.getAttribute('data-i18n') !== 'errors.savedNotice') continue;
                node.classList.remove('visible');
                clearFeedback(node);
            }
        }
        // Scheduling another edit is not evidence that storage recovered.
        if (text?.messageKey === 'errors.saving' && status.getAttribute('data-save-failed')) return;
        const key = JSON.stringify(text) + ok;
        if (lastSaveStatus === key)
            return;
        lastSaveStatus = key;
        const conflict = text?.messageKey === 'errors.saveConflict';
        const backup = !ok && (conflict || ['errors.checkStorage', 'errors.mediaSave'].includes(text?.messageKey));
        const files = $('#projectFilesButton');
        if (backup) files?.setAttribute('aria-describedby', 'saveStatusText');
        else files?.removeAttribute('aria-describedby');
        settingsNotice = conflict ? 'errors.conflictBackup' : backup ? 'shell.settingsBackupNotice' : 'shell.settingsNotice';
        if (modal.open) setText($('#projectSettingsNotice'), settingsNotice);
        if (ok) status.removeAttribute('data-save-failed');
        else status.setAttribute('data-save-failed', 'true');
        status.innerHTML = `<i style="background:${ok ? '#93a88d' : '#dd9c70'}"></i> <span id="saveStatusText">${esc(formatError(text))}</span>`;
        if (text?.messageKey) setText($('#saveStatusText'), text.messageKey, text.messageParams);
        else $('#saveStatusText').textContent = formatError(text);
    }
    function modalOpen(title, body, footer = '') {
        fileDialogGeneration++;
        modal.onreplace?.();
        modal.onreplace = null;
        modal.onclose?.();
        modal.onclose = null;
        modal.className = '';
        modal.innerHTML = `<div class="modal-head"><h2 id="modalTitle">${title?.messageKey ? text(title.messageKey, title.messageParams) : esc(title)}</h2><button class="icon-button" id="closeModal" ${attrs("aria-label", "shell.close")}>${icon('close')}</button></div>${body}${modalFeedbackMarkup}${footer}`;
        $('#closeModal').onclick = () => modal.close();
        modal.showModal();
    }
    return {icons, showHelp, showProjectFiles, confirmOverwrite, captureImportClose, toast, saveStatus, modalOpen};
}
