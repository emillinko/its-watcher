const { chromium } = require("playwright");
const fs = require("fs");

const API_URL =
  "https://api.jkokusai.co.jp/book/hotels/9365/rooms" +
  "?rooms%5B%5D%5Bcheckin_date%5D=2027%2F01%2F30" +
  "&rooms%5B%5D%5Bcheckout_date%5D=2027%2F01%2F31" +
  "&rooms%5B%5D%5Badults%5D=5" +
  "&rooms%5B%5D%5Bchildren%5D=0" +
  "&order=recommended" +
  "&is_day_use=false" +
  "&is_including_occupied=false" +
  "&bookable=true" +
  "&type=plan" +
  "&mcp_locale=ja-JP";

const HISTORY_FILE = "joetsu_notified.json";

async function main() {
  console.log("ホテルグリーンプラザ上越 空室チェック開始");

const browser = await chromium.launch({
  headless: true
});

const page = await browser.newPage();

try {
  const bookingUrl =
    "https://book.jkokusai.co.jp/booking/recommender?code=019f83ee-4c90-7c5f-adef-c5b9401ae037&checkin=2027%2F01%2F30&checkout=2027%2F01%2F31&type=plan&is_day_use=false&adults=5&kids_tiers=%5B%5D&room_count=1&mcp_currency=JPY";

  await page.goto(bookingUrl, {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });
  
  // 予約ページが実際に送信するAPIレスポンスを取得する
  console.log("予約ページを開いてAPI通信を待ちます");
  
  const apiResponsePromise = page.waitForResponse(
    response => {
      const url = decodeURIComponent(response.url());
  
      return (
        url.includes("/book/hotels/9365/rooms?") &&
        url.includes("2027/01/30") &&
        url.includes("2027/01/31") &&
        url.includes("type=plan") &&
        url.includes("adults")
      );
    },
    { timeout: 60000 }
  );
  
  await page.goto(bookingUrl, {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });
  
  const apiResponse = await apiResponsePromise;
  
  console.log("APIステータス:", apiResponse.status());
  
  if (!apiResponse.ok()) {
    const errorText = await apiResponse.text();
    throw new Error(
      `APIエラー: HTTP ${apiResponse.status()} ${errorText}`
    );
  }
  
  const result = await apiResponse.json();
  
  console.log("取得したプラン数:", result.plans?.length ?? 0);

  console.log("APIステータス:", result.status);
  console.log("API Response:", result.body);

  if (result.status !== 200) {
    throw new Error(`APIエラー: HTTP ${result.status}`);
  }

  const data = JSON.parse(result.body);
  // ここから下は既存の空室判定処理につなぐ
} finally {
  await browser.close();
}

  console.log("HTTPステータス:", response.status);

  if (!response.ok) {
    const errorBody = await response.text();
  
    console.log("===== APIエラー詳細 =====");
    console.log("HTTP:", response.status);
    console.log("Response:", errorBody);
    console.log("Request URL:", API_URL);
  
    throw new Error(`APIエラー: HTTP ${response.status}`);
  }

  const data = await response.json();
  const plans = Array.isArray(data.plans) ? data.plans : [];

  console.log("検索日:", data.search_params?.checkin_date);
  console.log("プラン数:", plans.length);

  let history = { available: false };

  if (fs.existsSync(HISTORY_FILE)) {
    try {
      history = JSON.parse(fs.readFileSync(HISTORY_FILE, "utf8"));
    } catch {
      console.log("履歴ファイルを初期化します");
    }
  }

  const available = plans.length > 0;

  if (available && !history.available) {
    const webhook = process.env.DISCORD_WEBHOOK_URL_PRIVATE;

    if (!webhook) {
      throw new Error("Discord Webhookが設定されていません");
    }

    const message = {
      content:
        "【ホテルグリーンプラザ上越 空室通知】\n" +
        "2027年1月30日（土）〜1月31日（日）\n" +
        "大人5名・1室\n" +
        `予約可能なプランが ${plans.length} 件見つかりました！\n` +
        "予約ページ：\n" +
        "https://book.jkokusai.co.jp/booking/recommender?code=019f83ee-4c90-7c5f-adef-c5b9401ae037&checkin=2027%2F01%2F30&checkout=2027%2F01%2F31&type=plan&is_day_use=false&adults=5&kids_tiers=%5B%5D&room_count=1&mcp_currency=JPY"
    };

    const discordResponse = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message)
    });

    if (!discordResponse.ok) {
      throw new Error(`Discord通知エラー: ${discordResponse.status}`);
    }

    console.log("Discord通知を送信しました");
  } else if (available) {
    console.log("空室あり・通知済みのため再通知しません");
  } else {
    console.log("空室なし");
  }

  fs.writeFileSync(
    HISTORY_FILE,
    JSON.stringify({ available }, null, 2) + "\n"
  );
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
