import { createApp } from "vue";
import App from "./App.vue";
import { ApiKey, createApi } from "./api";
import "./style.css";

const api = await createApi();
createApp(App).provide(ApiKey, api).mount("#app");
