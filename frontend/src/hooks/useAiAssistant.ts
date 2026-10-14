'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Grade } from '@/types';

export interface ChatMessage {
  id: string;
  from: 'ai' | 'user';
  text: string;
}

import { fetchWithAuth } from '@/lib/api';

export function useAiAssistant(name: string, grade?: Grade) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [thinking, setThinking] = useState(false);
  const historyRef = useRef<ChatMessage[]>([]);

  historyRef.current = messages;

  const send = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || thinking) return;

      const userMsg: ChatMessage = { id: `u-${Date.now()}`, from: 'user', text: trimmed };
      setMessages((m) => [...m, userMsg]);
      setThinking(true);

      const payloadHistory = historyRef.current.slice(-6).map((m) => ({
        role: m.from === 'user' ? 'user' : 'assistant',
        content: m.text,
      }));

      try {
        const res = await fetchWithAuth('/students/chat', {
          method: 'POST',
          body: JSON.stringify({
            message: trimmed,
            student_name: name,
            grade: grade || 5,
            history: payloadHistory,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          if (data?.reply) {
            setMessages((m) => [...m, { id: `a-${Date.now()}`, from: 'ai', text: data.reply }]);
            setThinking(false);
            return;
          }
        }
      } catch (err) {
        console.warn('Real LLM chat network fallback:', err);
      }

      // Safe local intelligent fallback in case of network issue
      const fallbackReply = replyFor(trimmed, name, grade);
      setMessages((m) => [...m, { id: `a-${Date.now()}`, from: 'ai', text: fallbackReply }]);
      setThinking(false);
    },
    [thinking, name, grade]
  );

  return { messages, thinking, send };
}

function replyFor(text: string, name: string, grade?: Grade): string {
  const q = text.toLowerCase().trim();
  const studentGrade = grade || 5;
  const isEarlyGrade = studentGrade <= 2;

  // 1. Greetings & Hello
  if (/^(hi|hello|hey|hiya|howdy|salam|hola|good\s*(morning|afternoon|evening)|hi elo|hello elo)(\s*!*)?$/i.test(q) || q === 'hi' || q === 'hello') {
    if (isEarlyGrade) {
      return `Hi ${name}! ⭐ I'm Elo, your learning friend! What fun thing do you want to learn today? Numbers, animals, shapes, or stories?`;
    }
    return `Hey ${name}! 👋 Great to see you! I'm Elo, your AI study buddy. What are we exploring today? You can ask me about math, science, English, or any fun puzzle!`;
  }

  // 2. How are you / Who are you
  if (q.includes('how are you') || q.includes('how r u')) {
    return `I'm super happy and ready to learn with you, ${name}! 🌟 How are you doing today?`;
  }
  if (q.includes('who are you') || q.includes('what are you') || q.includes('your name')) {
    return `I'm Elo, your friendly learning buddy! 🤖✨ I love helping you with school lessons, fun questions, and brain challenges. You can ask me anything!`;
  }

  // 3. Thank you
  if (q.includes('thank') || q.includes('thx') || q.includes('thanks')) {
    return `You're super welcome, ${name}! 🎈 High five! Let me know if you want to explore anything else!`;
  }

  // 4. Fractions & Math Division
  if (q.includes('fraction') || q.includes('half') || q.includes('quarter')) {
    if (isEarlyGrade) {
      return `Fractions are just equal pieces of something tasty, ${name}! 🍕 If we have 1 apple and cut it into 2 equal parts, each part is a half (1/2). If we cut it into 4 parts, each is one-fourth (1/4)!`;
    }
    return `Fractions are easy when you picture pizza, ${name}! 🍕 If a pizza is cut into 4 equal slices and you eat 1 slice, you ate 1/4 of it. The bottom number (4) is total slices, and the top number (1) is what you took. What fraction is left? 3/4!`;
  }

  // 5. Addition, Subtraction, Math
  if (q.includes('add') || q.includes('plus') || q.includes('+') || q.includes('math') || q.includes('number')) {
    if (isEarlyGrade) {
      return `Math is like a fun counting game, ${name}! 🎈 If you have 3 blue balloons and I give you 2 yellow balloons, you count 1, 2, 3, 4, 5! You have 5 balloons! What numbers do you want to add?`;
    }
    return `I love math, ${name}! 📐 Whether it's adding, multiplication tables, or solving word problems, I can show you simple steps. Tell me a math problem you want to solve!`;
  }

  // 6. Science General & Specific Concepts (Photosynthesis, Gravity, Sky, Magnet, Water Cycle)
  if (q.includes('what is science') || q === 'science') {
    if (isEarlyGrade) {
      return `Science is how we explore our amazing world, ${name}! 🔍 It means looking closely, asking "why?", and doing fun experiments to see how things grow, move, and work! Like finding out why rain falls or how birds fly!`;
    }
    return `Science is the adventure of discovering how everything in the universe works, ${name}! 🔬 From tiny cells inside our bodies to giant planets in space, scientists observe, test ideas, and find answers. What part of science do you like most: nature, space, or building things?`;
  }

  if (q.includes('photosynthesis') || q.includes('plant') || q.includes('flower') || q.includes('tree') || q.includes('leaf')) {
    if (isEarlyGrade) {
      return `Plants are amazing sun-catchers, ${name}! 🌿 They drink water with their roots, catch sunshine on their green leaves, and make their own yummy food. Plus, they make fresh air for us to breathe!`;
    }
    return `Plants are tiny food factories, ${name}! ☀️ They take in sunlight through leaves, water from the soil, and carbon dioxide from the air. Using sunlight power (photosynthesis), they make sugar for food and release clean oxygen for us to breathe!`;
  }

  if (q.includes('gravity') || q.includes('fall')) {
    if (isEarlyGrade) {
      return `Gravity is Earth's friendly invisible hug, ${name}! 🌍 It pulls everything down gently so our feet stay on the ground and our toys don't float away into the clouds!`;
    }
    return `Gravity is the invisible force that pulls objects toward each other, ${name}! 🍎 Earth's huge gravity pulls us toward its center, which is why we don't float away and why dropped objects fall to the floor!`;
  }

  if (q.includes('sky') || q.includes('blue')) {
    return `The sky looks blue because of sunshine and air, ${name}! ☀️ Sunlight has all the colors of the rainbow. When it hits the air around Earth, blue light bounces and scatters in every direction more than other colors!`;
  }

  if (q.includes('water') || q.includes('rain') || q.includes('cloud')) {
    if (isEarlyGrade) {
      return `Clouds are fluffy water droplets floating in the sky, ${name}! 🌧️ When they get too heavy, the water falls down as rain to give drinks to plants and trees!`;
    }
    return `That's the water cycle, ${name}! 💧 Sunshine warms up rivers and oceans (evaporation), the water vapor rises into the sky to make clouds (condensation), and when heavy enough, it falls as rain (precipitation)!`;
  }

  // 7. Space, Solar System, Planets
  if (q.includes('space') || q.includes('planet') || q.includes('moon') || q.includes('sun') || q.includes('star') || q.includes('earth') || q.includes('mars')) {
    return `Zooming into space! 🚀 The Sun is a giant warm star at the center, and our Earth is planet number 3! Did you know the Moon has no wind or rain, so astronauts' footprints stay there forever? What planet is your favorite?`;
  }

  // 8. Animals, Dinosaurs & Nature
  if (q.includes('animal') || q.includes('dinosaur') || q.includes('dog') || q.includes('cat') || q.includes('lion') || q.includes('bird') || q.includes('fish')) {
    return `Animals are so fascinating! 🦁 Did you know that octopuses have 3 hearts and blue blood? And birds are actually distant cousins of dinosaurs! Which animal do you want to learn about?`;
  }

  // 9. Coding & Computers
  if (q.includes('computer') || q.includes('code') || q.includes('robot') || q.includes('game') || q.includes('program') || q.includes('ai')) {
    if (isEarlyGrade) {
      return `Computers are like friendly robots that follow instructions, ${name}! 🤖 When you tell it: "walk 2 steps and jump," that instruction is called code!`;
    }
    return `Coding is just giving recipes to a computer! 💻 You tell it exact step-by-step instructions (algorithms). With code, people build games like Minecraft, websites, and rockets! Want to know how code works?`;
  }

  // 10. English, Reading, Words & Grammar
  if (q.includes('noun') || q.includes('verb') || q.includes('adjective') || q.includes('english') || q.includes('reading') || q.includes('story') || q.includes('word')) {
    if (q.includes('noun')) {
      return `A noun is a naming word, ${name}! 🎒 It names a person (teacher), place (park), thing (pencil), or animal (puppy). Can you spot a noun in your room?`;
    }
    if (q.includes('verb')) {
      return `A verb is an action word, ${name}! 🏃 Anything you can DO is a verb: run, jump, read, sleep, laugh! What's an action word you like?`;
    }
    if (q.includes('adjective')) {
      return `An adjective is a describing word, ${name}! 🎨 It tells us what something is like: "big dog", "sweet apple", "sparkly star"!`;
    }
    return `I love stories and words, ${name}! 📚 Words let us paint pictures in our minds and share ideas. Do you want to learn vocabulary, grammar, or write a fun story together?`;
  }

  // 11. Challenge, Riddles & Quizzes
  if (q.includes('challenge') || q.includes('quiz') || q.includes('riddle') || q.includes('puzzle')) {
    return isEarlyGrade
      ? `Mini-riddle time, ${name}! 🧩 I have 4 legs, a wagging tail, and I love to play fetch. What am I? (Say your guess!)`
      : `Challenge time, ${name}! 🧠 A farmer has 15 apples. He gives 3 to his horse and packs the rest into baskets of 4. How many baskets does he fill? Tell me how you solved it!`;
  }

  // 12. Smart fallback tailored to the question
  return `That’s a great question about "${text}", ${name}! 🌟 In Grade ${studentGrade}, we can explore this together. Could you tell me what you'd like to understand first about it? I'll explain it in a super clear, fun way!`;
}