export type Loc = { kind: 'dir' | 'html' | 'text'; path: string }

export type PageView = {
  file: string
  title: string
  shots: string[]
  sizes: number[][]
  index: number
  status: 'rendering' | 'ready' | 'error'
  message: string
  mode: 'slides' | 'pages'
  hasSlides: boolean
}

export type Preview = { file: string; text: string; isMarkdown: boolean }

declare module 'claude-code' {
  interface PluginState {
    'deck-browser': {
      stack: Loc[]
      page: PageView | null
      preview: Preview | null
      touched: string[]
      tick: number
      isOpen: boolean
      openCount: number
      follow: boolean
    }
  }
}
