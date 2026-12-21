import { createApp } from 'vue'
import App from './App.vue'
import { reportErrors } from './lib/errors.ts'
import { router } from './router.ts'
import './styles/main.css'

const app = createApp(App).use(router)
reportErrors(app)
app.mount('#app')
