import styled, { css } from 'styled-components'

export const Container = styled.div`
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  font-size: 0.8rem;
  user-select: none;
`

export const Controls = styled.div`
  display: grid;
  gap: 5px;
  font-size: 0.75rem;
  > label, > div { display: flex; align-items: center; gap: 5px; min-width: 0; }
  span { flex: 1; overflow-wrap: anywhere; }
  small { line-height: 1.45; }
  > button { margin: 0; color: inherit; }
  button:disabled { opacity: 0.55; cursor: default; }
  input:focus-visible { outline: 2px solid ${(p) => p.theme.accentColor}; }
`

export const Top = styled.div`
  max-height: 75%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px 6px;
  border-bottom: 1px solid ${(p) => p.theme.borderColor};
  background: ${(p) => p.theme.bgColor};
  color: ${(p) => p.theme.primaryFontColor};
`

export const Search = styled.div`
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 8px;
  background: ${(p) => p.theme.hoverColor};
  color: ${(p) => p.theme.primaryFontColor};
  border: 1px solid transparent;
  transition: border-color 140ms ease;

  &:focus-within {
    border-color: ${(p) => p.theme.accentColor};
  }

  > i {
    font-size: 0.85rem;
    color: ${(p) => p.theme.labelFontColor};
  }

  input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    outline: none;
    font-size: 0.78rem;
    color: ${(p) => p.theme.primaryFontColor};
    font-family: inherit;

    &::placeholder {
      color: ${(p) => p.theme.labelFontColor};
      opacity: 0.7;
    }
  }
`

export const IconButton = styled.button`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  padding: 2px;
  border-radius: 5px;
  background: transparent;
  color: ${(p) => p.theme.labelFontColor};
  cursor: pointer;
  font-size: 0.8rem;

  &:hover:not(:disabled) {
    background: ${(p) => p.theme.borderColor};
    color: ${(p) => p.theme.primaryFontColor};
  }

  &:focus-visible {
    outline: 2px solid ${(p) => p.theme.accentColor};
    outline-offset: 1px;
  }

  &:disabled {
    cursor: default;
  }

`

export const Status = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 0 2px 0 4px;
  font-size: 0.72rem;
  line-height: 1.45;
  color: ${(p) => p.theme.primaryFontColor};
  overflow-wrap: anywhere;
`

export const Error = styled.div`
  font-size: 0.66rem;
  color: ${(p) => p.theme.dangerColor};
  padding: 0 4px;
`

export const List = styled.div`
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 2px 0 8px;
`

export const Section = styled.div`
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 4px;
  font-size: 0.65rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.07em;
  color: ${(p) => p.theme.labelFontColor};

  span + span {
    font-weight: 500;
    text-transform: none;
    letter-spacing: 0;
  }
`

const markStyle = css`
  mark {
    background: ${(p) => p.theme.accentColorFocused};
    color: ${(p) => p.theme.accentColor};
    border-radius: 3px;
    padding: 0 1px;
  }
`

export const Row = styled.div<{ $active?: boolean }>`
  display: flex;
  align-items: flex-start;
  margin: 1px 6px;
  border-radius: 7px;
  color: ${(p) => (p.$active ? p.theme.primaryFontColor : p.theme.unselectedFontColor)};
  background: ${(p) => (p.$active ? p.theme.fileTreeSelectedBgColor : 'transparent')};
  ${markStyle}
`

export const OpenRow = styled.button`
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
  padding: 5px 8px;
  border: 0;
  border-radius: 7px;
  font: inherit;
  color: inherit;
  background: transparent;
  cursor: pointer;
  text-align: left;

  &:focus-visible {
    outline: 2px solid ${(p) => p.theme.accentColor};
    outline-offset: -2px;
  }
`

export const RowTitle = styled.span`
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-weight: 500;
  min-width: 0;

  > i {
    font-size: 0.85rem;
    opacity: 0.75;
    line-height: 1.3;
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

/** Quiet superscript count: this document also exists in other places. */
export const CopyBadge = styled.button<{ $open?: boolean }>`
  flex: none;
  align-self: flex-start;
  margin: 2px 5px 0 0;
  min-width: 15px;
  height: 13px;
  padding: 0 4px;
  border: 0;
  border-radius: 7px;
  font-family: inherit;
  font-size: 0.58rem;
  font-weight: 600;
  line-height: 13px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  background: ${(p) => (p.$open ? p.theme.accentColorFocused : p.theme.hoverColor)};
  color: ${(p) => (p.$open ? p.theme.accentColor : p.theme.labelFontColor)};

  &:hover {
    background: ${(p) => p.theme.accentColorFocused};
    color: ${(p) => p.theme.accentColor};
  }

  &:focus-visible {
    outline: 2px solid ${(p) => p.theme.accentColor};
    outline-offset: 1px;
  }
`

export const Snippet = styled.span`
  margin-left: 19px;
  font-size: 0.7rem;
  line-height: 1.35;
  color: ${(p) => p.theme.unselectedFontColor};
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;

  .line {
    margin-right: 6px;
    font-family: 'SF Mono', monospace;
    font-size: 0.62rem;
    color: ${(p) => p.theme.labelFontColor};
  }
`

export const RowMeta = styled.span`
  display: flex;
  gap: 8px;
  margin-left: 19px;
  font-size: 0.66rem;
  color: ${(p) => p.theme.labelFontColor};

  .dir {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
    font-family: 'SF Mono', monospace;
    opacity: 0.85;
  }

  .age {
    flex: none;
  }
`

export const Copies = styled.div`
  display: flex;
  flex-direction: column;
  margin: 0 6px 4px 22px;
  padding-left: 6px;
  border-left: 1px solid ${(p) => p.theme.borderColor};
`

export const CopyRow = styled.button`
  display: flex;
  align-items: center;
  gap: 2px;
  border: 0;
  background: transparent;
  text-align: left;
  padding: 3px 6px;
  border-radius: 5px;
  cursor: pointer;
  font-family: 'SF Mono', monospace;
  font-size: 0.66rem;
  color: ${(p) => p.theme.labelFontColor};
  overflow: hidden;
  white-space: nowrap;
  min-width: 0;

  > span {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  &:hover {
    background: ${(p) => p.theme.fileTreeSelectedBgColor};
    color: ${(p) => p.theme.primaryFontColor};
  }

  &:focus-visible {
    outline: 2px solid ${(p) => p.theme.accentColor};
    outline-offset: -2px;
  }
`

export const Empty = styled.div`
  padding: 24px 16px;
  text-align: center;
  font-size: 0.8rem;
  color: ${(p) => p.theme.labelFontColor};
`

export const MoreButton = styled.button`
  display: block;
  margin: 6px auto 4px;
  padding: 4px 10px;
  border: 1px solid ${(p) => p.theme.borderColor};
  border-radius: 6px;
  background: transparent;
  color: ${(p) => p.theme.labelFontColor};
  font-family: inherit;
  font-size: 0.7rem;
  cursor: pointer;

  &:hover {
    background: ${(p) => p.theme.hoverColor};
    color: ${(p) => p.theme.primaryFontColor};
  }

  &:focus-visible {
    outline: 2px solid ${(p) => p.theme.accentColor};
    outline-offset: 1px;
  }
`
