import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import { CompletionItemFeature } from 'vscode-languageclient/lib/common/completion';
import { DynamicFeature, StaticFeature } from 'vscode-languageclient/lib/common/features';
import { CompletionRegistrationOptions } from 'vscode-languageserver-protocol';

type CompletionDecorator = (provider: vscode.CompletionItemProvider) => vscode.CompletionItemProvider;

/** Adds a local completion resolver even when the connected server does not provide one. */
class MatlabCompletionFeature extends CompletionItemFeature {
    constructor (private readonly client: MatlabLanguageClient) {
        super(client);
    }

    protected registerLanguageProvider (options: CompletionRegistrationOptions, id: string): [vscode.Disposable, vscode.CompletionItemProvider] {
        const [registration, original] = super.registerLanguageProvider(options, id);
        const decorate = this.client.decorateCompletion;
        if (decorate === undefined || options.documentSelector === null) {
            return [registration, original];
        }

        const provider = decorate(original);
        const selector = this.client.protocol2CodeConverter.asDocumentSelector(options.documentSelector);
        const replacement = vscode.languages.registerCompletionItemProvider(selector, provider, ...(options.triggerCharacters ?? []));
        registration.dispose();
        return [replacement, provider];
    }
}

export class MatlabLanguageClient extends LanguageClient {
    decorateCompletion?: CompletionDecorator;

    // The base constructor calls this before the client starts or registers providers.
    registerFeature (feature: StaticFeature | DynamicFeature<unknown>): void {
        super.registerFeature(feature instanceof CompletionItemFeature ? new MatlabCompletionFeature(this) : feature);
    }
}
