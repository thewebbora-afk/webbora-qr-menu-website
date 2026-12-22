// Sample menu — single source of truth for prices.
// The frontend fetches this via GET /api/menu and the server re-prices
// every order from this list, so a tampered client cannot change prices.
export const MENU = [
  { id: "paneer-tikka", name: "Paneer Tikka", price: 299, category: "Starters", veg: true, desc: "Char-grilled cottage cheese, mint chutney" },
  { id: "hara-bhara-kebab", name: "Hara Bhara Kebab", price: 229, category: "Starters", veg: true, desc: "Spinach, peas and potato patties" },
  { id: "chicken-tikka", name: "Chicken Tikka", price: 329, category: "Starters", veg: false, desc: "Smoky tandoor chicken, onion rings" },
  { id: "butter-chicken", name: "Butter Chicken", price: 349, category: "Mains", veg: false, desc: "Creamy tomato makhani, kasuri methi" },
  { id: "paneer-butter-masala", name: "Paneer Butter Masala", price: 319, category: "Mains", veg: true, desc: "Rich makhani gravy, fresh cream" },
  { id: "dal-makhani", name: "Dal Makhani", price: 269, category: "Mains", veg: true, desc: "Slow-cooked black dal, white butter" },
  { id: "veg-biryani", name: "Veg Biryani", price: 249, category: "Biryani & Rice", veg: true, desc: "Seeraga samba rice, raita on the side" },
  { id: "chicken-biryani", name: "Chicken Biryani", price: 329, category: "Biryani & Rice", veg: false, desc: "Dum-cooked, mirchi salan and raita" },
  { id: "masala-dosa", name: "Masala Dosa", price: 179, category: "South Indian", veg: true, desc: "Crisp dosa, spiced potato, sambar" },
  { id: "idli-sambar", name: "Idli Sambar (4 pc)", price: 129, category: "South Indian", veg: true, desc: "Steamed idlis, sambar, coconut chutney" },
  { id: "butter-naan", name: "Butter Naan", price: 59, category: "Breads", veg: true, desc: "Tandoor naan brushed with butter" },
  { id: "garlic-naan", name: "Garlic Naan", price: 79, category: "Breads", veg: true, desc: "Garlic and coriander naan" },
  { id: "masala-chai", name: "Masala Chai", price: 49, category: "Beverages", veg: true, desc: "Kadak chai with ginger and elaichi" },
  { id: "cold-coffee", name: "Cold Coffee", price: 149, category: "Beverages", veg: true, desc: "Blended cold coffee, chocolate drizzle" },
  { id: "sweet-lassi", name: "Sweet Lassi", price: 99, category: "Beverages", veg: true, desc: "Thick Punjabi lassi, malai top" },
  { id: "gulab-jamun", name: "Gulab Jamun (2 pc)", price: 99, category: "Desserts", veg: true, desc: "Warm jamun, rose syrup" },
];

export const MENU_BY_ID = Object.fromEntries(MENU.map((m) => [m.id, m]));
