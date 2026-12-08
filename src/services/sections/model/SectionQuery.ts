import * as vscode from 'vscode';
import { SectionData, SectionModel } from './SectionModel';

type SectionResult = { status: 'notReady' | 'noSection' }
| { status: 'ready', section: SectionData, sectionRanges: SectionData[] };

/** Provides the same parsed section data to execution commands and editor decorations. */
export class SectionQuery {
    constructor (private readonly model: SectionModel) {}

    onDidUpdate (listener: (editor: vscode.TextEditor) => void): vscode.Disposable {
        return this.model.on('onSectionsUpdated', ({ editor }: { editor: vscode.TextEditor }) => listener(editor));
    }

    getSectionForEditor (editor: vscode.TextEditor): SectionResult {
        const data = this.model.getSectionsForFile(editor.document.uri);
        if (data?.isDirty !== false || data.sectionsTree === undefined) {
            return { status: 'notReady' };
        }

        const section = data.sectionsTree.find(editor.selection.active.line);
        return section === undefined
            ? { status: 'noSection' }
            : { status: 'ready', section, sectionRanges: data.sectionRanges };
    }
}
