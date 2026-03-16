# Changelog

All notable changes to Lasso will be documented in this file.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.0.1] - 2026-03-16

### Changed
- Install instructions now recommend `npm install -g lasso-llm` so `lasso <command>` works after install

## [1.0.0] - 2026-03-05

### Added
- Initial release of Lasso, a document management system that corrals your LLM context for code generation
- Supports Claude Code and Cursor
- Default installation uses "no sync" mode
- "Full sync" mode allows Git integration and code-aware documentation
- Slash commands: `/lasso-generate`, `/lasso-scan`, `/lasso-update`
- Lasso Browser available via CLI `lasso browse`

[Unreleased]: https://github.com/yagmin/lasso/compare/v1.0.1...HEAD
[1.0.1]: https://github.com/yagmin/lasso/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/yagmin/lasso/releases/tag/v1.0.0