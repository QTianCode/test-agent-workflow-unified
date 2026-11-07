import type { BenchmarkTask } from "../types.js";

export const task09MultiStepEcommerce: BenchmarkTask = {
  id: "09-multi-step-ecommerce",
  name: "Multi-step E-commerce Add to Cart",
  stage: "M1",
  description: "浏览商品、加入购物车、进结算页、填地址、提交订单",
  fixtureUrl: "http://localhost:3000/fixtures/shop.html",
  initialState: "电商首页，3 个商品卡片，每个有 'Add to Cart' 按钮",
  goal: "把第 2 个商品加购，进购物车点 Checkout，填地址表单，提交订单看到 'Order placed'",
  success: {
    description: "订单提交成功",
    assertions: [
      { kind: "url", expected: "http://localhost:3000/order/confirmed" },
      {
        kind: "text",
        locator: { kind: "role", role: "heading" },
        expected: "Order placed",
      },
    ],
  },
};
