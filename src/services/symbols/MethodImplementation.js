'use strict';

const path = require('node:path');

async function methodImplementation (vscode, owner, ownerFile, methodName, lookupLocation) {
  const topic = owner + '.' + methodName;
  const hasOwnerFile = typeof ownerFile === 'string' && path.isAbsolute(ownerFile);
  const normalize = file => process.platform === 'win32' ? path.normalize(file).toLowerCase() : path.normalize(file);
  const classDir = hasOwnerFile ? path.dirname(ownerFile) : '';
  const inClassFolder = hasOwnerFile && normalize(path.basename(classDir)) === normalize('@' + owner.split('.').at(-1));
  const sibling = path.join(classDir, methodName + '.m');
  const stat = inClassFolder && await vscode.workspace.fs?.stat(vscode.Uri.file(sibling)).catch(() => undefined);
  if (stat && (stat.type & vscode.FileType.File)) {
    return { topic, file: sibling, selectionKey: '', helpFile: sibling, definingClass: owner };
  }
  if (!lookupLocation) return undefined;
  const location = await lookupLocation();
  if (typeof location !== 'string' || !path.isAbsolute(location) || !/\.m$/iu.test(location)) {
    return { topic, definingClass: owner, sourceUnavailable: true,
      ownerFile: typeof ownerFile === 'string' ? ownerFile : undefined,
      reportedLocation: typeof location === 'string' ? location : undefined };
  }
  if (!hasOwnerFile) return undefined;
  const inline = normalize(location) === normalize(ownerFile);
  const external = inClassFolder && normalize(location) === normalize(sibling);
  if (!inline && !external) return undefined;
  const fileTopic = inline ? location + '>' + methodName : location;
  return { topic, file: path.normalize(location), selectionKey: inline ? methodName : '',
    helpFile: fileTopic, definingClass: owner };
}

module.exports = { methodImplementation };
