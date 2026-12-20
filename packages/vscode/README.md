# Weave for VS Code

Support for [Weave](https://github.com/3dnxstudio/Weave) (`.wv`), the language for multiplayer web apps.

- **Colors**, including the code inside `"${...}"`.
- **Errors and warnings as you type**, the same as `weave check`, with the hint of the compiler.
- **Tooltips**: hover a variable or a field, such as `note.votes`, to see how concurrent changes to it are merged.
- **Snippets** for the usual blocks: `app`, `shared`, `presence`, `action`, `for`, `modal`, `drop`, `cursors`...

Everything runs on your machine, and no setting is needed.

## Install

The extension is not on the Marketplace yet. From a copy of the repository:

```bash
npm install
npm run vscode
code --install-extension packages/vscode/build/weave.vsix
```
