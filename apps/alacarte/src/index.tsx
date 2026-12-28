/* @refresh reload */
import { render } from '@solidjs/web'
import './index.css'
import CharacterPreview from './presentation/screens/CharacterPreview'

// 今は試写の画面だけ。一覧 (shell) は段 2 で足す
render(() => <CharacterPreview />, document.getElementById('root')!)
